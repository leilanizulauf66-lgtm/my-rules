#!/usr/bin/env python3
"""Surge .sgmodule (jiuyueqingcheng/surge qx) -> Egern YAML module converter.
Follows upstream: clones/pulls upstream repo, converts all modules, writes modules/*.yaml + modules.json."""
import json, os, re, subprocess, sys, datetime
ROOT=os.path.dirname(os.path.abspath(__file__))
UP=os.path.join(ROOT,'.upstream')
CMCC_FIXED_SCRIPT='https://raw.githubusercontent.com/leilanizulauf66-lgtm/my-rules/main/egern-modules/cmcc-sign-v2.js?v=20270101'
CMCC_AUTOLOGIN_MATCH=r"match: '^https:\/\/(client\.app\.coc\.10086\.cn|10086\.online-cmcc\.cn)\/.*(autoLogin|refreshSession)'"
CMCC_CLEAN_SCRIPT='https://raw.githubusercontent.com/leilanizulauf66-lgtm/my-rules/main/egern-modules/cmcc-ad-clean.js?v=20270101-2'
CMCC_CLEAN_NOTE='自维护版 v20270101-2：原生 Egern Headers、透明图片与空响应；保留加密响应校验。'
def configure_cmcc_clean(text):
    return cmcc_clean_yaml(text)
def cmcc_clean_yaml(text):
    # Pin the response cleaner; leave upstream endpoint scope and reject rules unchanged.
    text = re.sub(r"https://(?:surge\.168434\.xyz/qx/js|raw\.githubusercontent\.com/[^'\s]+)/(?:cmcc-ad-clean\.js)(?:\?[^'\s]*)?", lambda _: CMCC_CLEAN_SCRIPT, text)
    if CMCC_CLEAN_NOTE not in text:
        text = text.replace("description: '", "description: '" + CMCC_CLEAN_NOTE, 1)
    return text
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
            if len(p)==3 and p[1]=='-' and p[2].startswith('reject'):
                rules.append(('url_regex',p[0],'REJECT'))
            elif len(p)==3: urlrw.append((p[0],p[1],p[2]))
        elif section=='Header Rewrite':
            m=re.match(r'http-(request|response)\s+(\S+)\s+header-(add|replace|delete|del)\s+(\S+)(?:\s+(.*))?$',line)
            if m:
                g=list(m.groups()); g[2]={'del':'delete'}.get(g[2],g[2]); headrw.append(tuple(g))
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
            else: out.append("      arguments: {_compat.$argument: ''}")  # Egern compat: without this Surge/QX scripts lack $persistentStore/$done, CK not saved
            if d.get('enable')=='false': out.append("      disabled: true")
    if hosts:
        out.append('mitm:\n  hostnames:')
        for h in hosts: out.append(f"    - {q(h)}")
    return '\n'.join(out)+'\n', meta, skipped

OWN=[
 # (源文件(egern-modules下), 输出名, 名称, 说明, 标签)
 ('siri-llm.yaml','own-siri-llm.yaml','Siri 大模型','Siri/写作工具/视觉智能接自建网关大模型，模块设置填 Z 钥匙，Provider 选 openai','AI'),
 ('kotomi-checkin.yaml','own-kotomi-checkin.yaml','Kotomi 每日签到','琴美 Emby 管理站每日签到，填账号密码自动登录','签到'),
 ('thxnk-checkin.yaml','own-thxnk-checkin.yaml','周三晚签到','thxnk.cc 每日签到，填账号密码自动登录','签到'),
 ('omn-checkin.yaml','own-omn-checkin.yaml','OmniAI 每日签到','OmniAI 每日签到，填邮箱密码自动登录','签到'),
 ('xingchi-checkin.yaml','own-xingchi-checkin.yaml','星驰每日签到','星驰签到（抓 token+refresh，VPS 已自动签，手机版备用）','签到'),
 ('china-mobile-noads.yaml','own-china-mobile-noads.yaml','中国移动去广告','拦截移动 App 开屏/弹窗广告接口，需 MITM，装后清缓存冷启动','去广告'),
 ('egern-panel-widget.yaml','own-egern-panel-widget.yaml','小松鼠面板','仿 Loon 面板：大延迟+出口+各策略组延迟，流量/连接/内存 Egern 读不到','小组件'),
 ('workbuddy-balance-widget.yaml','own-workbuddy-balance-widget.yaml','WorkBuddy 余额','深紫卡片圆环小组件：实时监控 WorkBuddy 6账号剩余积分（国际5+国内1），走VPS内网接口','小组件'),
 ('china-mobile-widget.yaml','own-china-mobile-widget.yaml','中国移动小组件','移动话费/流量桌面小组件，打开 App 自动抓登录信息','小组件'),
 ('adblock-sukka.yaml','own-adblock-sukka.yaml','去广告·强力版','Sukka 全量广告追踪域名 REJECT，无需 MITM','去广告'),
 ('Redirect2Turrit-Pro.sgmodule','own-redirect2turrit.yaml','TG外链跳转Turrit Pro','t.me 等外链跳转 Turrit，邀请/机器人/帖子直达','工具'),
 ('Spotify.sgmodule','own-spotify-pro.yaml','Spotify 解锁 Pro','部分解锁 Premium：去广告、去随机播放（音质/下载无效）','会员'),
 ('Spotify-Lyrics.sgmodule','own-spotify-lyrics.yaml','Spotify 歌词增强','外语歌词翻译简体中文双语显示，网易云补全','工具'),
]
OWN_EXTERNAL=[
 ('yandere.yaml','yande.re 动漫图','Egern 动漫图小组件：yande.re/Konachan 取图放桌面/锁屏，默认30分钟换图、擦边分级 q 默认开，放桌面建议关 q','小组件','https://raw.githubusercontent.com/a13609y/yandere-widget/main/yandere.yaml'),
 ('rex-hub','rex-hub 模块站','自建 Rex 模块管理站（Rex 格式模块收集同步，每天07:00），点开站点管理挑选，非 Egern 导入','工具','https://rex-hub.leilanizulauf66.workers.dev/'),
]
def own_modules(today):
    src_dir=os.path.join(os.path.dirname(ROOT),'egern-modules'); out=[]
    for src,yname,name,desc,tag in OWN:
        sp=os.path.join(src_dir,src)
        if not os.path.exists(sp):
            out.append({'file':src,'name':name,'category':'我的模块','schedule':tag,'desc':desc,'update':today,'status':'失效','yaml':None,'synced':today}); continue
        text=open(sp,encoding='utf-8',errors='replace').read()
        if src.endswith('.sgmodule'):
            ytext,meta,skipped=convert(text)
        else:
            ytext,skipped=text,[]
        open(os.path.join(ROOT,'modules',yname),'w',encoding='utf-8').write(ytext)
        out.append({'file':src,'name':name,'category':'我的模块','schedule':tag,'desc':desc,'update':today,'status':'正常','yaml':yname,'skipped':skipped,'synced':today,'own':True})
    for file,name,desc,tag,url in OWN_EXTERNAL:
        out.append({'file':file,'name':name,'category':'我的模块','schedule':tag,'desc':desc,'update':today,'status':'正常','yaml':None,'url':url,'synced':today,'own':True})
    return out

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
        if item['file'] == 'cmcc-sign.sgmodule':
            yaml_text = yaml_text.replace('https://surge.168434.xyz/qx/js/cmcc_sign.js', CMCC_FIXED_SCRIPT)
            yaml_text = yaml_text.replace('自动获取与刷新 CK', '修复并发覆盖掉 CK（自维护版），自动获取与刷新 CK')
            # 自维护版 v2：autoLogin 捕获扩新域名+老域名任意段，MITM 加新域名（上游只认老域名 LN 段，模板抓不到天天掉 CK）
            yaml_text = re.sub(r"match: '\^https:[^']*autoLogin[^']*'", CMCC_AUTOLOGIN_MATCH, yaml_text)
            if '10086.online-cmcc.cn' not in yaml_text.split('mitm:')[-1]:
                yaml_text = yaml_text.replace("    - 'client.app.coc.10086.cn'", "    - 'client.app.coc.10086.cn'\n    - '10086.online-cmcc.cn'")
        if item['file'] == 'chinaMobile.sgmodule':
            yaml_text = cmcc_clean_yaml(yaml_text)
            yaml_text = yaml_text.replace('https://raw.githubusercontent.com/jiuyueqingcheng/surge/main/qx/qx-reject.js', 'https://raw.githubusercontent.com/leilanizulauf66-lgtm/my-rules/main/egern-modules/china-mobile-reject.js?v=20270101-2')
        yname=item['file'].replace('.sgmodule','.yaml')
        open(os.path.join(ROOT,'modules',yname),'w',encoding='utf-8').write(yaml_text)
        index.append({**item,'status':'正常','yaml':yname,'skipped':skipped,'synced':today})
    index=own_modules(today)+index
    json.dump(index,open(os.path.join(ROOT,'modules.json'),'w'),ensure_ascii=False,indent=1)
    print(f"converted {sum(1 for i in index if i['status']=='正常')}/{len(index)}")
if __name__=='__main__': main()
