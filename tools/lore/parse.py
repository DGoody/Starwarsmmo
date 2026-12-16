import json, re
def clean(s): return re.sub(r"<ref.*?(</ref>|/>)|\{\{[^{}\n]*\}\}|<!--.*?-->","",s,flags=re.S)
def field(txt,name):
    m=re.search(r"^\|%s=(.*?)(?=^\|\w+=|^\}\})"%name,clean(txt),re.S|re.M); return m.group(1).strip() if m else ""
def link_names(s): return [m.group(1).strip() for m in re.finditer(r"\[\[([^\]|#]+)",s)]
def first_link(s): l=link_names(s); return l[0] if l else (s.strip() or None)
def grid(s):
    m=re.search(r"\b([A-Z])-(\d{1,2})\b",s); return f"{m.group(1)}-{m.group(2)}" if m else None
def infobox(txt,kind):
    m=re.search(r"\{\{%s.*"%kind,clean(txt),re.S); return m.group(0) if m else ""
