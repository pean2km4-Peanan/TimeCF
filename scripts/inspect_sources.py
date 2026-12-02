import json, collections, datetime, openpyxl
from pathlib import Path

base=Path('D:/2569/OMS/Time')
w=openpyxl.load_workbook(base/'ใบสั่ง69.xlsx',read_only=True,data_only=True)
out=[]
for s in w:
    rows=list(s.iter_rows(min_row=2,values_only=True))
    clean=[r for r in rows if r[2] is not None]
    dates=collections.Counter(str(r[11])[:4] for r in clean)
    statuses=collections.Counter(str(r[3]) for r in clean)
    tokens=collections.Counter(t for r in clean for t in str(r[3]).split())
    records=[r for r in clean if str(r[11]).startswith('2026')]
    ids=collections.Counter(str(r[2]) for r in clean)
    out.append({'sheet':s.title,'count':len(clean),'years':dict(dates),'statuses':statuses.most_common(),'tokens':dict(tokens),'2026':len(records),'2026Tokens':dict(collections.Counter(t for r in records for t in str(r[3]).split())),'createdRange':[str(min(r[11] for r in clean if isinstance(r[11],datetime.datetime))),str(max(r[11] for r in clean if isinstance(r[11],datetime.datetime)))],'duplicateIds':[k for k,v in ids.items() if v>1],'unknownCostPrefixes':dict(collections.Counter(str(r[15])[:7] for r in clean if not str(r[15]).startswith('B308'))),'activity':dict(collections.Counter(str(r[14]) for r in clean))})
print(json.dumps(out,ensure_ascii=False,indent=2))
