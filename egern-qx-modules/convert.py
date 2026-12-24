#!/usr/bin/env python3
"""Surge .sgmodule (jiuyueqingcheng/surge qx) -> Egern YAML module converter.
Follows upstream: clones/pulls upstream repo, converts all modules, writes modules/*.yaml + modules.json."""
import json, os, re, subprocess, sys, datetime
ROOT=os.path.dirname(os.path.abspath(__file__))
UP=os.path.join(ROOT,'.upstream')
def sync():
    if os.path.isdir(os.path.join(UP,'.git')):
        subprocess.run(['git','-C',UP,'pull','-q'],check=False)
    else:
        subprocess.run(['git','clone','-q','--depth','1','https://github.com/jiuyueqingcheng/surge.git',UP],check=True)
def q(s): return "'" + str(s).replace("'","''") + "'"
def parse_kv(s):
    # split by commas not inside quotes/parens
    parts,cur,depth,inq=[], '',0,False
    for ch in s:
        if ch=='"': inq=not inq
        if not inq:
            if ch in '([': depth+=1
            if ch in ')]': depth-=1
        if ch==',' and depth==0 and not inq:
            parts.append(cur);cur=''
        else: cur+=ch
    if cur: parts.append(cur)
    d={}
    for p in parts:
        if '=' in p:
            k,v=p.split('=',1); d[k.strip()]=v.strip().strip('"')
    return d
RULEMAP={'DOMAIN':'domain','DOMAIN-SUFFIX':'domain_suffix','DOMAIN-KEYWORD':'domain_keyword','IP-CIDR':'ip_cidr','IP-CIDR6':'ip_cidr6','GEOIP':'geoip','URL-REGEX':'url_regex','DEST-PORT':'dest_port','IP-ASN':'asn','DOMAIN-WILDCARD':'domain_wildcard'}
def convert(text):
    meta={}; section=None; scripts=[]; rules=[]; body=[]; urlrw=[]; headrw=[]; hosts=[]; skipped=[]
    for line in text.splitlines():
        line=line.strip()
        if not line or line.startswith('#') and not line.startswith('#!'): continue
        if line.startswith('#!'):
            if '=' in line: k,v=line[2:].split('=',1); meta[k.strip()]=v.strip()
            continue
        if line.startswith('['): section=line.strip('[]'); continue
        if section=='MITM' and line.startswith('hostname'):
            v=line.split('=',1)[1].replace('%APPEND%','').strip()
            hosts=[h.strip() for h in v.split(',') if h.strip() and not h.strip().startswith('-')]
        elif section=='Script' and '=' in line:
            name,rest=line.split('=',1); d=parse_kv(rest); scripts.append((name.strip(),d))
        elif section=='Rule':
            p=line.split(',')
            if len(p)>=3 and p[0] in RULEMAP: rules.append((RULEMAP[p[0]],p[1],p[2]))
            else: skipped.append(line)
        elif section=='Body Rewrite':
            m=re.match(r"(http-(?:request|response)-jq)\s+(\S+)\s+'(.*)'$",line)
            if m: body.append((m.group(1).replace('http-','').replace('-jq','_jq'),m.group(2),m.group(3)))
            else: skipped.append(line)
        elif section=='URL Rewrite':
            p=line.rsplit(' ',2)
            if len(p)==3: urlrw.append((p[0],p[1],p[2]))
        elif section=='Header Rewrite':
            m=re.match(r'http-(request|response)\s+(\S+)\s+header-(add|replace|delete)\s+(\S+)(?:\s+(.*))?$',line)
            if m: headrw.append(m.groups())
            else: skipped.append(line)
        elif section: skipped.append(f'[{section}] {line}')
    out=[]
    out.append(f"name: {q(meta.get('name','未命名模块'))}")
    if meta.get('desc'): out.append(f"description: {q(meta['desc']+'（Egern 转换版，上游 ZenmoFeiShi QX / jiuyueqingcheng Surge）')}")
    out.append(f"author: {q(meta.get('author','ZenmoFeiShi'))}")
    if rules:
        out.append('rules:')
        for t,m,p in rules: out.append(f"  - {t}: {{match: {q(m)}, policy: {p}}}")
    if urlrw:
        out.append('url_rewrites:')
        for m,loc,st in urlrw:
            out.append(f"  - match: {q(m)}\n    location: {q(loc)}")
            if st.isdigit(): out.append(f"    status_code: {st}")
    if headrw:
        out.append('header_rewrites:')
        for typ,m,act,name,val in headrw:
            out.append(f"  - {act}: {{match: {q(m)}, name: {q(name)}, value: {q(val or '')}, type: {typ}}}")
    if body:
        out.append('body_rewrites:')
        for t,m,f in body: out.append(f"  - {t}: {{match: {q(m)}, filter: {q(f)}}}")
    if scripts:
        out.append('scriptings:')
        for name,d in scripts:
            typ=d.get('type','')
            kind={'http-request':'http_request','http-response':'http_response','cron':'schedule','generic':'generic'}.get(typ)
            if not kind: skipped.append(f'script {name} type={typ}'); continue
            out.append(f"  - {kind}:")
            out.append(f"      name: {q(name)}")
            if kind in ('http_request','http_response'): out.append(f"      match: {q(d.get('pattern',''))}")
            if kind=='schedule': out.append(f"      cron: {q(d.get('cronexp','0 8 * * *'))}")
            out.append(f"      script_url: {q(d.get('script-path',''))}")
            if d.get('requires-body')=='1': out.append("      body_required: true")
            if d.get('binary-body-mode')=='1': out.append("      binary_body: true")
            if d.get('timeout'): out.append(f"      timeout: {d['timeout']}")
            if d.get('argument'): out.append(f"      arguments: {{_compat.$argument: {q(d['argument'])}}}")
            if d.get('enable')=='false': out.append("      disabled: true")
    if hosts:
        out.append('mitm:\n  hostnames:')
        for h in hosts: out.append(f"    - {q(h)}")
    return '\n'.join(out)+'\n', meta, skipped
def main():
    sync()
    catalog=json.load(open(os.path.join(UP,'qx/catalog.json')))
    os.makedirs(os.path.join(ROOT,'modules'),exist_ok=True)
    index=[]; today=datetime.date.today().isoformat()
    for item in catalog:
        src=os.path.join(UP,'qx/modules',item['file'])
        if not os.path.exists(src):
            index.append({**item,'status':'失效','yaml':None}); continue
        yaml_text,meta,skipped=convert(open(src,encoding='utf-8',errors='replace').read())
        yname=item['file'].replace('.sgmodule','.yaml')
        open(os.path.join(ROOT,'modules',yname),'w',encoding='utf-8').write(yaml_text)
        index.append({**item,'status':'正常','yaml':yname,'skipped':skipped,'synced':today})
    json.dump(index,open(os.path.join(ROOT,'modules.json'),'w'),ensure_ascii=False,indent=1)
    print(f"converted {sum(1 for i in index if i['status']=='正常')}/{len(index)}")
if __name__=='__main__': main()
