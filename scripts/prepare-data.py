"""Read the supplied workbooks without mutation and prepare the dashboard snapshot.

Usage: python scripts/prepare-data.py [--orders PATH] [--mapping PATH]
The workbook KPI text is source evidence, never executable instructions.
"""
import argparse
from collections import Counter
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, ROUND_HALF_UP
import hashlib
import json
from pathlib import Path
import openpyxl


def text(value):
    if value is None:
        return ''
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return str(value)


def iso_date(value):
    if value is None or value == '':
        return None
    if isinstance(value, (date, datetime)):
        return value.strftime('%Y-%m-%d')
    value = text(value).strip()
    for fmt in ('%Y%m%d', '%Y-%m-%d', '%Y-%m-%d %H:%M:%S'):
        try:
            return datetime.strptime(value, fmt).date().isoformat()
        except ValueError:
            pass
    raise ValueError(f'Invalid date: {value!r}')


def money(value):
    if value is None or value == '':
        return None
    return float(Decimal(str(value)).quantize(Decimal('.01'), rounding=ROUND_HALF_UP))


def cents_total(rows, key):
    return sum(int(Decimal(str(r[key])) * 100) for r in rows if r[key] is not None) / 100


def stage(row):
    tokens = row['systemStatus'].split()
    for token in ('CLSD', 'TECO', 'REL', 'CRTD'):
        if token in tokens:
            return token
    return 'OTHER'


def summarize(rows):
    stages = Counter(stage(r) for r in rows)
    return {'total': len(rows), 'stages': dict(stages),
            'closedRate': stages['CLSD']/len(rows)*100 if rows else None,
            'actual': cents_total(rows, 'actual'), 'plan': cents_total(rows, 'plan')}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--orders', type=Path, default=Path('D:/2569/OMS/Time/ใบสั่ง69.xlsx'))
    parser.add_argument('--mapping', type=Path, default=Path('D:/2569/OMS/Time/Data.xlsx'))
    parser.add_argument('--as-of', default='2026-12-02', help='Dashboard reference date, ISO format')
    args = parser.parse_args()
    date.fromisoformat(args.as_of)
    dest = Path(__file__).resolve().parents[1]/'public'/'data'
    dest.mkdir(parents=True, exist_ok=True)

    mapping_book = openpyxl.load_workbook(args.mapping, read_only=True, data_only=True)
    offices = [{'id': text(r[0]), 'name': text(r[1]), 'code': text(r[2]),
                'business': text(r[3]), 'parent': text(r[4])}
               for r in mapping_book['Data'].iter_rows(min_row=2, values_only=True) if r[0]]
    office_map = {o['id']: o for o in offices}
    kpi_title = text(mapping_book['KPI']['B3'].value)
    kpi_source_text = text(mapping_book['KPI']['C3'].value)
    parents = list(dict.fromkeys(o['parent'] for o in offices))
    mapping_book.close()

    book = openpyxl.load_workbook(args.orders, read_only=True, data_only=True)
    rows, source_sheets, empty_rows, bad_dates = [], [], [], []
    for sheet in book:
        source_sheets.append({'name': sheet.title, 'headers': list(next(sheet.iter_rows(values_only=True))),
                              'sourceRange': f'A1:Z{sheet.max_row}'})
        for rownum, r in enumerate(sheet.iter_rows(min_row=2, values_only=True), 2):
            if not r[2]:
                empty_rows.append({'sheet': sheet.title, 'row': rownum})
                continue
            cost = text(r[15])
            mapped = office_map.get(cost[:7])
            dates = {}
            for key, index in [('start',0),('due',1),('poDate',10),('created',11),('approved',24)]:
                try:
                    dates[key] = iso_date(r[index])
                except ValueError:
                    dates[key] = None
                    bad_dates.append({'id':text(r[2]),'sheet':sheet.title,'row':rownum,'field':key,'value':text(r[index])})
            rows.append({'id': text(r[2]), 'type': text(r[22]).upper(),
                         'office': mapped['id'] if mapped else None,
                         'parent': mapped['parent'] if mapped else None,
                         **dates,
                         'systemStatus': text(r[3]), 'userStatus': text(r[9]),
                         'description': text(r[4]), 'actual': money(r[8]), 'plan': money(r[18]),
                         'costCenter': cost, 'workCenter': text(r[16]), 'activity': text(r[14]),
                         'customer': text(r[7]), 'po': text(r[5]), 'business': text(r[13]),
                         'createdBy':text(r[12]),'systemCondition':text(r[6]),'profitCenter':text(r[17]),
                         'wbs':text(r[19]),'maintenanceItem':text(r[20]),'secondaryWorkCenter':text(r[21]),
                         'subnetwork':text(r[23]),'settlementTotal':money(r[25]),
                         'sheet': sheet.title, 'sourceRow': rownum})
    book.close()

    def source_info(path):
        return {'file': path.name, 'sha256':hashlib.sha256(path.read_bytes()).hexdigest(),
                'modified':datetime.fromtimestamp(path.stat().st_mtime,timezone(timedelta(hours=7))).isoformat()}

    all_2026 = [r for r in rows if r['created'] and r['created'].startswith('2026-')]
    kpi_rows = [r for r in rows if r['type']=='ZW03' and r['created'] and '2026-01-01' <= r['created'] <= '2026-10-31']
    id_counts = Counter(r['id'] for r in rows)
    ids_by_type = Counter((r['type'],r['id']) for r in rows)
    date_fields = ['created','start','due','approved']
    analysis = {
        'allSource': summarize(rows), 'created2026': summarize(all_2026),
        'priorYears':len(rows)-len(all_2026),
        'byYear':dict(sorted(Counter(r['created'][:4] if r['created'] else 'unknown' for r in rows).items())),
        'types2026':{t:summarize([r for r in all_2026 if r['type']==t]) for t in dict.fromkeys(r['type'] for r in rows)},
        'parents2026':{p:summarize([r for r in all_2026 if r['parent']==p]) for p in parents},
        'offices2026':{o['id']:summarize([r for r in all_2026 if r['office']==o['id']]) for o in offices},
        'provisionalKpi':{'all':summarize(kpi_rows), 'parents':{p:summarize([r for r in kpi_rows if r['parent']==p]) for p in parents}},
        'unmappedOffices':[{'id':r['id'],'type':r['type'],'costCenter':r['costCenter'],'business':r['business'],'created':r['created'],'sheet':r['sheet'],'row':r['sourceRow']} for r in rows if r['office'] is None],
        'duplicateIds':[{'id':k,'count':v} for k,v in id_counts.items() if v>1],
        'duplicateTypeIds':[{'type':k[0],'id':k[1],'count':v} for k,v in ids_by_type.items() if v>1],
        'dateCoverage':{f:{'missing':sum(r[f] is None for r in rows),'min':min((r[f] for r in rows if r[f]),default=None),'max':max((r[f] for r in rows if r[f]),default=None)} for f in date_fields},
        'invalidDates':bad_dates, 'skippedBlankIdRows':empty_rows,
        'negativeAmounts':{f:sum(r[f] is not None and r[f]<0 for r in rows) for f in ['actual','plan']},
        'blankAmounts':{f:sum(r[f] is None for r in rows) for f in ['actual','plan']},
        'deletionFlag':{'all':sum('DLFL' in r['systemStatus'].split() for r in rows),'created2026':sum('DLFL' in r['systemStatus'].split() for r in all_2026),'kpi':sum('DLFL' in r['systemStatus'].split() for r in kpi_rows)},
        'zw03Activities':dict(Counter(r['activity'] for r in rows if r['type']=='ZW03')),
        'sourceSheets':source_sheets,
        'limitations':[
            'ข้อมูลเป็นสถานะปัจจุบันของใบสั่งในไฟล์ ไม่มีวันที่ปิดงานจริงและไม่มีประวัติสถานะย้อนหลัง',
            'ปี 2569 กรองจากคอลัมน์สร้างเมื่อ มีข้อมูลถึง 30 พฤศจิกายน 2569 จึงยังไม่ครบสิ้นปี',
            'ต้นทาง KPI ระบุช่วงเปิดใบสั่ง 1 มกราคม–31 ตุลาคม 2568 การใช้ช่วงเดือนเดียวกันในปี 2569 เป็นสมมติฐานรอยืนยัน',
            'เป้าหมายปี 2569 ยังรอประกาศในเอกสาร จึงใช้ระดับปี 2568 ชั่วคราว 87/89/91/93/95 เปอร์เซ็นต์',
            'เอกสาร KPI ไม่มีสูตรระบุ CLSD หรือ TECO หน้าเว็บจึงแสดงนิยาม CLSD ที่เลือกใช้ให้ตรวจสอบ และแยก TECO ต่างหาก',
            'ผู้ใช้ระบุวัดผลชีต wz03 แต่ต้นทางใช้ชื่อชีต zw03 และประเภท ZW03 ซึ่งใช้เป็นชุดวัดผลในรายงาน',
            'ไม่มีตารางกำหนดรหัสกิจกรรมที่เข้าข่าย KPI จึงใช้ใบสั่ง ZW03 ตามที่ผู้ใช้ระบุทั้งหมดในช่วงคำนวณ',
            'มี 1 รายการศูนย์ต้นทุนไม่ตรงตารางการไฟฟ้า แสดงในกลุ่มไม่พบการไฟฟ้าและไม่โยกเข้ากลุ่มหลักโดยเดา',
            'ผลรวมค่าจริงและตามแผนคงค่าติดลบไว้ตามต้นทาง ไม่ใช่ยอดรับชำระและไม่ใช้แทนจำนวนปิดงาน'
        ]}
    latest_created = analysis['dateCoverage']['created']['max']
    meta = {'title':'รายงานสถานะใบสั่งงาน ปี 2569','year':2569,'calendarYear':2026,
            'asOf':args.as_of,'latestCreated':latest_created,'sourceRecordCount':len(rows),
            'sources':[source_info(args.orders),source_info(args.mapping)],
            'sourceSheets':source_sheets,'snapshotNote':'สถานะระบบตามไฟล์ที่ได้รับ ไม่ใช่การเชื่อม SAP แบบสด',
            'limitations':analysis['limitations']}
    kpi = {'type':'ZW03','title':kpi_title,'scopeStart':'2026-01-01','scopeEnd':'2026-10-31',
           'scopeStatus':'provisional','sourceScopeYear':2568,'targetStatus':'provisional',
           'targets':[87,89,91,93,95],'numeratorStatus':'CLSD','formulaStatus':'assumption',
           'sourceLocation':'Data.xlsx / KPI!B3:C3', 'sourceText':kpi_source_text,
           'notes':analysis['limitations'][2:7]}
    payload = {'meta':meta,'offices':offices,'parents':parents,'kpi':kpi,'rows':rows}
    (dest/'orders.js').write_text('window.ORDER_DATA = '+json.dumps(payload,ensure_ascii=False,separators=(',',':'))+';\n',encoding='utf-8')
    (dest/'analysis.json').write_text(json.dumps(analysis,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    print(json.dumps({'sourceCount':len(rows),'2026':analysis['created2026'],
                      'kpi':analysis['provisionalKpi'], 'unmapped':analysis['unmappedOffices'],
                      'duplicates':analysis['duplicateIds'],'invalidDates':len(bad_dates),
                      'files':{'orders.js':(dest/'orders.js').stat().st_size,'analysis.json':(dest/'analysis.json').stat().st_size}},ensure_ascii=False,indent=2))


if __name__ == '__main__':
    main()
