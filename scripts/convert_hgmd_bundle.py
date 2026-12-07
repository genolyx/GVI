#!/usr/bin/env python3
"""Convert the licensed HGMD allmut MySQL dump to a verified GVI XLTX.

No database server is used. SQL is parsed as data and never executed. Source
strings/numeric literals are stored as Excel text; NULL/empty values are blank.
Every output cell is read back and compared via a canonical SHA256 row stream.
"""
from __future__ import annotations
import argparse,collections,gzip,hashlib,io,json,os,re,tarfile,time,zipfile
from pathlib import Path
from openpyxl import Workbook,load_workbook
from openpyxl.cell import WriteOnlyCell
from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE

ESCAPES={'0':'\0','b':'\b','n':'\n','r':'\r','t':'\t','Z':'\x1a'}
NUMERIC=re.compile(r'[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?\Z')
REQUIRED={'gene','hgvs','hgvsAll','tag','disease','pmid','pmidAll','amino','codon','codonAff','refseq','acc_num','chromosome','startCoord','endCoord'}


def parse_values(text):
    """Yield literal-only MySQL VALUES rows; reject expressions/ambiguous SQL."""
    i=0;n=len(text)
    def skip():
        nonlocal i
        while i<n and text[i].isspace():i+=1
    while True:
        skip()
        if i>=n:raise ValueError('Missing SQL statement terminator')
        if text[i]==';':
            i+=1;skip()
            if i!=n:raise ValueError('Trailing SQL after VALUES')
            return
        if text[i]!='(':raise ValueError('Expected VALUES tuple')
        i+=1;row=[]
        while True:
            skip()
            if i>=n:raise ValueError('Truncated VALUES tuple')
            if text[i]=="'":
                i+=1;out=[];closed=False
                while i<n:
                    c=text[i];i+=1
                    if c=='\\':
                        if i>=n:raise ValueError('Truncated SQL escape')
                        e=text[i];i+=1
                        # MySQL preserves backslash before LIKE wildcards.
                        out.append('\\'+e if e in ('%','_') else ESCAPES.get(e,e))
                    elif c=="'":
                        if i<n and text[i]=="'":out.append("'");i+=1
                        else:closed=True;break
                    else:out.append(c)
                if not closed:raise ValueError('Unterminated SQL string')
                value=''.join(out)
            else:
                start=i
                while i<n and text[i] not in ',)':i+=1
                token=text[start:i].strip()
                if token=='NULL':value=None
                elif NUMERIC.fullmatch(token):value=token
                else:raise ValueError('Non-literal SQL token rejected')
            row.append(value)
            skip()
            if i>=n:raise ValueError('Truncated VALUES tuple')
            if text[i]==',':i+=1;continue
            if text[i]==')':i+=1;break
            raise ValueError('Invalid VALUES delimiter')
        yield row
        skip()
        if i<n and text[i]==',':i+=1;continue
        if i>=n or text[i]!=';':raise ValueError('Expected tuple separator or terminator')


def canonical(row):
    return (json.dumps([None if v is None or v=='' else str(v) for v in row],ensure_ascii=False,separators=(',',':'))+'\n').encode('utf-8')


def file_hash(path):
    h=hashlib.sha256()
    with Path(path).open('rb') as f:
        for chunk in iter(lambda:f.read(8*1024*1024),b''):h.update(chunk)
    return h.hexdigest()


def convert(bundle,output,release):
    bundle=Path(bundle);output=Path(output);report_path=Path(str(output)+'.validation.json')
    if output.exists() or report_path.exists():raise ValueError('Refusing to overwrite existing output/report')
    if output.suffix.lower()!='.xltx':raise ValueError('Output must have .xltx extension')
    output.parent.mkdir(parents=True,exist_ok=True)
    partial=output.with_name(output.stem+'.partial.xltx')
    if partial.exists():raise ValueError('Partial output exists; inspect it before retrying')
    print('Checking bundle gzip integrity...',flush=True)
    # Consume to EOF to verify outer gzip CRC and uncompressed length.
    with gzip.open(bundle,'rb') as f:
        for _ in iter(lambda:f.read(8*1024*1024),b''):pass
    bundle_sha=file_hash(bundle)
    print('Bundle integrity verified. Reading allmut...',flush=True)
    wb=Workbook(write_only=True);wb.template=True;ws=wb.create_sheet('allmut');ws.freeze_panes='A2'
    wb.properties.title=f'HGMD {release} GRCh38';wb.properties.description='allmut from licensed HGMD bundle; source values preserved; no database SQL executed.'
    digest=hashlib.sha256();columns=[];row_count=0;stat=collections.Counter();tags=collections.Counter();types=collections.Counter();accessions=set();allmut_done=False;statements=0
    try:
        with tarfile.open(bundle,'r|gz') as tar:
            for member in tar:
                if member.name!=f'hgmd_pro-{release}.dump.gz':continue
                with gzip.GzipFile(fileobj=tar.extractfile(member)) as raw:
                    stream=io.TextIOWrapper(raw,encoding='utf-8',errors='strict',newline='')
                    in_schema=False;found_table=False
                    for line in stream:
                        if line.startswith('CREATE TABLE `allmut` ('):
                            if found_table:raise ValueError('Duplicate allmut table')
                            found_table=True;in_schema=True;continue
                        if in_schema:
                            match=re.match(r'\s+`([^`]+)`\s',line)
                            if match:columns.append(match.group(1))
                            if line.startswith(')'):
                                in_schema=False
                                if len(columns)!=len(set(columns)) or not REQUIRED.issubset(columns):raise ValueError('Missing or duplicate required allmut columns')
                                ws.append(columns);digest.update(canonical(columns));index={c:i for i,c in enumerate(columns)}
                                print('Schema columns:',len(columns),flush=True)
                            continue
                        if line.startswith('INSERT INTO `allmut`'):
                            prefix='INSERT INTO `allmut` VALUES '
                            if not line.startswith(prefix) or not columns:raise ValueError('Unsupported allmut INSERT layout')
                            statements+=1
                            for row in parse_values(line[len(prefix):]):
                                if len(row)!=len(columns):raise ValueError('SQL row width differs from schema')
                                row_count+=1
                                if row_count>=1048576:raise ValueError('Excel worksheet row limit exceeded')
                                accession=row[index['acc_num']]
                                if not accession or accession in accessions:raise ValueError('Missing or duplicate accession')
                                accessions.add(accession)
                                for c in ['gene','hgvs','tag','pmid','pmidAll','refseq']:
                                    if not row[index[c]]:stat['missing_'+c]+=1
                                if row[index['gene']] and row[index['hgvs']]:stat['gvi_mountable_rows']+=1
                                tags[row[index['tag']] or '(missing)']+=1;types[row[index.get('mutype',index['tag'])]]+=1
                                cells=[]
                                for c,value in zip(columns,row):
                                    if value is None or value=='':cells.append(None);continue
                                    if len(value)>32767 or ILLEGAL_CHARACTERS_RE.search(value):raise ValueError('Excel cannot preserve a source value in column '+c)
                                    cell=WriteOnlyCell(ws,value=value);cell.data_type='s';cells.append(cell)
                                ws.append(cells);digest.update(canonical(row))
                                if row_count%100000==0:print('Converted rows:',row_count,flush=True)
                        elif found_table and line.startswith('UNLOCK TABLES;'):
                            allmut_done=True;break
                break
        if not allmut_done or not row_count:raise ValueError('Incomplete or missing allmut data section')
        wb.save(partial)
        print('Workbook saved. Verifying every cell...',flush=True)
        check=load_workbook(partial,read_only=True,data_only=False)
        if not check.template or check.sheetnames!=['allmut']:raise ValueError('Invalid template structure')
        read_digest=hashlib.sha256();read_count=0
        for row in check['allmut'].iter_rows():
            values=[cell.value for cell in row]
            if len(values)>len(columns):raise ValueError('Extra output columns')
            values += [None]*(len(columns)-len(values))
            if any(cell.data_type=='f' for cell in row):raise ValueError('Unexpected Excel formula')
            read_digest.update(canonical(values));read_count+=1
            if read_count%100000==0:print('Verified rows:',read_count,flush=True)
        check.close()
        if read_count!=row_count+1 or read_digest.hexdigest()!=digest.hexdigest():raise ValueError('Full cell-value/row-count roundtrip verification failed')
        with zipfile.ZipFile(partial) as z:
            if z.testzip() is not None:raise ValueError('Workbook ZIP CRC failed')
            if b'application/vnd.openxmlformats-officedocument.spreadsheetml.template.main+xml' not in z.read('[Content_Types].xml'):raise ValueError('Output is not a real XLTX template')
        result={'release':release,'assembly':'GRCh38','sourceBundle':str(bundle),'sourceBundleSha256':bundle_sha,'sourceTable':'allmut','sourceStatements':statements,'rows':row_count,'columns':columns,'uniqueAccessions':len(accessions),'tagCounts':dict(tags),'mutationTypeCounts':dict(types),'coverage':dict(stat),'sourceValuesSha256':digest.hexdigest(),'outputValuesSha256':read_digest.hexdigest(),'allValuesVerified':True,'blankPolicy':'SQL NULL and empty string are Excel blanks; all other SQL literal values are Excel text','output':str(output),'outputSha256':file_hash(partial),'outputBytes':partial.stat().st_size,'validatedAt':time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime())}
        # Publish the report before the workbook; no active configuration is changed.
        report_partial=Path(str(report_path)+'.partial');report_partial.write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n');os.chmod(report_partial,0o640)
        os.chmod(partial,0o640);partial.replace(output);report_partial.replace(report_path)
        print('COMPLETE',json.dumps({k:result[k] for k in ['output','rows','uniqueAccessions','outputBytes','allValuesVerified','outputSha256']}),flush=True)
        return result
    except BaseException:
        # Leave only an explicitly named partial artifact for diagnosis.
        try:wb.close()
        except Exception:pass
        raise

if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('bundle');p.add_argument('output');p.add_argument('--release',required=True);a=p.parse_args();convert(a.bundle,a.output,a.release)
