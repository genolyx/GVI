#!/usr/bin/env python3
"""Independent CSV-vs-workbook accession/core-field audit; emits aggregates only."""
import collections,csv,gzip,io,json,os,re,sys,tarfile,zipfile
from pathlib import Path
from xml.etree import ElementTree as ET
bundle,workbook=sys.argv[1:3]
expected={};sources=collections.Counter();duplicate=0
with tarfile.open(bundle,'r|gz') as tar:
 for m in tar:
  if m.name not in ('HGMD_Advanced_Substitutions.csv.gz','HGMD_Advanced_Micro_Lesions.csv.gz'):continue
  sub='Substitutions' in m.name
  with gzip.GzipFile(fileobj=tar.extractfile(m)) as g:
   for row in csv.DictReader(io.TextIOWrapper(g,encoding='utf-8-sig',newline='')):
    key=row['ACC_NUM' if sub else 'acc_num'].strip()
    if not key:raise ValueError('CSV accession missing')
    record={'gene':row['gene'].strip(),'hgvs':row['HGVS_cdna' if sub else 'hgvs'].strip(),'tag':row['Variant_class' if sub else 'tag'].strip(),'pmid':row['pmid'].strip()}
    if key in expected:
     duplicate+=1
     if expected[key]!=record:raise ValueError('Conflicting CSV accessions')
    expected[key]=record;sources[m.name]+=1
  if len(sources)==2:break
print('CSV accessions loaded:',len(expected),flush=True)
ns='{http://schemas.openxmlformats.org/spreadsheetml/2006/main}';headers={};seen=set();mismatch=collections.Counter();rows=0;matched=0;sheet=None;normalized_mismatch=collections.Counter();difference_kinds=collections.Counter()
with zipfile.ZipFile(workbook) as z:
 with z.open('xl/worksheets/sheet1.xml') as f:
  for event,el in ET.iterparse(f,events=('start','end')):
   if event=='start' and el.tag==ns+'sheetData':sheet=el
   if event!='end' or el.tag!=ns+'row':continue
   row={}
   for c in el:
    column=c.attrib['r'].rstrip('0123456789')
    if not headers or column in headers:
     if c.attrib.get('t')=='inlineStr':value=''.join(c.itertext())
     else:value=c.findtext(ns+'v',default='')
     row[column]=value
   if not headers:headers={k:v for k,v in row.items() if v in ('acc_num','gene','hgvs','tag','pmid')}
   else:
    rows+=1;values={field:row.get(column,'').strip() for column,field in headers.items()};key=values['acc_num']
    if key in expected:
     seen.add(key);matched+=1
     for field,value in expected[key].items():
      if values[field]!=value:
       mismatch[field]+=1
       left,right=value,values[field]
       if field=='hgvs':
        left=re.sub(r'^[cnr]\.', '', left.rsplit(':',1)[-1]);right=re.sub(r'^[cnr]\.', '', right.rsplit(':',1)[-1])
        left='' if left.lower() in {'null','none'} else left;right='' if right.lower() in {'null','none'} else right
        if left==right:difference_kinds['hgvs_transcript_and_cdot_notation' if left else 'hgvs_blank_notation']+=1
       elif field=='pmid':
        missing={'','none','null','na','nan','n/a','.','-','0'}
        left='' if left.lower() in missing else left;right='' if right.lower() in missing else right
        if left==right:difference_kinds['pmid_blank_notation']+=1
       if left!=right:normalized_mismatch[field]+=1
   if sheet is not None:sheet.clear()
result={'sourceCsvRows':dict(sources),'sourceCsvUniqueAccessions':len(expected),'sourceCsvDuplicateAccessions':duplicate,'workbookRows':rows,'csvAccessionsFoundInWorkbook':len(seen),'csvAccessionsMissingFromWorkbook':len(expected)-len(seen),'additionalAllmutAccessions':rows-matched,'coreFieldDifferences':dict(mismatch),'normalizedCoreFieldDifferences':dict(normalized_mismatch),'explainedRepresentationDifferences':dict(difference_kinds)}
p=Path(workbook+'.csv-audit.json');p.write_text(json.dumps(result,indent=2)+'\n');os.chmod(p,0o640)
print(json.dumps(result),flush=True)
if len(seen)!=len(expected) or normalized_mismatch:sys.exit(2)
