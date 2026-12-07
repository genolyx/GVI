#!/usr/bin/env python3
"""Download official gnomAD GRCh37 v2.1.1 chromosome sites and tabix indexes.
Resume .partial files; verify GCS size and MD5 before publishing each file.
Only a complete, validated catalog receives INSTALLATION_COMPLETE.json.
"""
import argparse,base64,concurrent.futures,hashlib,json,os,re,subprocess,time,urllib.request
from pathlib import Path
BASE='https://storage.googleapis.com/gcp-public-data--gnomad/'

def objects(cohort):
    url='https://storage.googleapis.com/storage/v1/b/gcp-public-data--gnomad/o?prefix=release/2.1.1/vcf/'+cohort+'/&maxResults=1000'
    data=json.load(urllib.request.urlopen(url,timeout=60))
    if data.get('nextPageToken'):raise RuntimeError('Unexpected pagination')
    pattern=re.compile(r'gnomad\.'+cohort+r'\.r2\.1\.1\.sites\.([0-9]+|X|Y)\.vcf\.bgz(?:\.tbi)?$')
    return [x for x in data['items'] if pattern.fullmatch(x['name'].split('/')[-1])]

def download(item,dest):
    target=dest/item['name'].split('/')[-1];partial=Path(str(target)+'.partial');check=Path(str(target)+'.verified.json')
    expected=int(item['size']);md5=item['md5Hash']
    if target.exists() and target.stat().st_size==expected and check.exists():
        meta=json.loads(check.read_text())
        if meta.get('md5')==md5:return target.name
    for attempt in range(4):
        result=subprocess.run(['curl','--fail','--location','--silent','--show-error','--retry','8','--retry-delay','3','--connect-timeout','30','--speed-time','120','--speed-limit','1024','--continue-at','-','--output',str(partial),BASE+item['name']])
        if result.returncode or not partial.exists() or partial.stat().st_size!=expected:
            time.sleep(3);continue
        digest=hashlib.md5()
        with partial.open('rb') as f:
            for chunk in iter(lambda:f.read(8*1024*1024),b''):digest.update(chunk)
        if base64.b64encode(digest.digest()).decode()!=md5:raise RuntimeError('Checksum mismatch: '+target.name)
        partial.replace(target)
        check.write_text(json.dumps({'md5':md5,'bytes':expected,'source':BASE+item['name']}))
        print('verified',target.name,expected,flush=True);return target.name
    raise RuntimeError('Download failed: '+target.name)

def main():
    parser=argparse.ArgumentParser();parser.add_argument('dest',nargs='?',default='/data/reference/annotation/gnomad37');parser.add_argument('-j',type=int,default=8);args=parser.parse_args()
    dest=Path(args.dest);dest.mkdir(parents=True,exist_ok=True)
    import fcntl
    lock=(dest/'.download.lock').open('w');fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
    items=objects('exomes')+objects('genomes')
    expected={f'gnomad.{cohort}.r2.1.1.sites.{chrom}.vcf.bgz{suffix}' for cohort in ['exomes','genomes'] for chrom in [*map(str,range(1,23)),'X',*(['Y'] if cohort=='exomes' else [])] for suffix in ['', '.tbi']}
    if {i['name'].split('/')[-1] for i in items}!=expected:raise RuntimeError('Incomplete official catalog')
    (dest/'download-manifest.json').write_text(json.dumps({'assembly':'GRCh37','version':'2.1.1','files':items},indent=2))
    print('START',len(items),'objects',sum(int(i['size']) for i in items),'bytes',flush=True)
    with concurrent.futures.ThreadPoolExecutor(max_workers=args.j) as pool:
        list(pool.map(lambda item:download(item,dest),sorted(items,key=lambda i:int(i['size']))))
    for vcf in sorted(dest.glob('*.vcf.bgz')):
        header=subprocess.check_output(['bcftools','view','-h',str(vcf)],text=True)
        if 'GRCh37' not in header and 'human_g1k_v37' not in header:raise RuntimeError('Unconfirmed assembly: '+vcf.name)
        subprocess.run(['tabix','-l',str(vcf)],check=True,stdout=subprocess.DEVNULL)
    marker={'assembly':'GRCh37','version':'2.1.1','verifiedObjects':len(items),'completedAt':time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime())}
    (dest/'INSTALLATION_COMPLETE.json').write_text(json.dumps(marker,indent=2))
    print('COMPLETE',json.dumps(marker),flush=True)
if __name__=='__main__':main()
