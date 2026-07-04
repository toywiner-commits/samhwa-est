/* ===========================================================
   삼화부동산 매물장 - app.js
   IndexedDB 기반 오프라인 매물 관리 시스템
   =========================================================== */

(function(){
'use strict';

const DB_NAME = 'samhwa_realestate_db';
const DB_VERSION = 1;
const STORE = 'properties';

const TYPE_DEFS = [
  { key:'sale',    label:'매매',   chip:'type-sale' },
  { key:'jeonse',  label:'전세',   chip:'type-jeonse' },
  { key:'wolse',   label:'월세',   chip:'type-wolse' },
  { key:'sanga',   label:'상가',   chip:'type-sanga' },
  { key:'apt',     label:'아파트', chip:'type-apt' },
  { key:'buyer',   label:'매수희망', chip:'type-buyer' },
  { key:'inquiry', label:'문의',   chip:'type-inquiry' },
];
const TYPE_MAP = Object.fromEntries(TYPE_DEFS.map(t=>[t.key,t]));

// Field key expansion (compact seed -> full record)
const FIELD_FULL = {
  id:'id', t:'type', r:'region', sh:'sheet', d:'date', a:'address',
  lp:'landPyeong', bp:'buildingPyeong', pp:'pricePerPyeong', p:'price',
  lo:'loanInfo', ai:'actualInvest', ar:'area', bt:'businessType',
  pm:'premium', sl:'sales', c:'contactPerson', n:'note', ex:'expiry',
  st:'status', ri:'rentInfo'
};

let db = null;
let allRecords = [];      // full in-memory cache
let currentType = 'sale';
let searchTerm = '';
let statusFilterVal = '';
let regionFilterVal = '';
let sortKey = 'date';
let sortDir = 'desc';
let selectedId = null;

const $ = sel => document.querySelector(sel);
const $$ = sel => Array.from(document.querySelectorAll(sel));

/* ----------------------- IndexedDB layer ----------------------- */

function openDB(){
  return new Promise((resolve,reject)=>{
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e)=>{
      const _db = e.target.result;
      if(!_db.objectStoreNames.contains(STORE)){
        const store = _db.createObjectStore(STORE, { keyPath:'id' });
        store.createIndex('type','type',{unique:false});
        store.createIndex('region','region',{unique:false});
        store.createIndex('status','status',{unique:false});
      }
    };
    req.onsuccess = (e)=> resolve(e.target.result);
    req.onerror = (e)=> reject(e.target.error);
  });
}

function dbGetAll(){
  return new Promise((resolve,reject)=>{
    const tx = db.transaction(STORE,'readonly');
    const store = tx.objectStore(STORE);
    const req = store.getAll();
    req.onsuccess = ()=> resolve(req.result);
    req.onerror = (e)=> reject(e.target.error);
  });
}

function dbCount(){
  return new Promise((resolve,reject)=>{
    const tx = db.transaction(STORE,'readonly');
    const req = tx.objectStore(STORE).count();
    req.onsuccess = ()=> resolve(req.result);
    req.onerror = (e)=> reject(e.target.error);
  });
}

function dbPut(record){
  return new Promise((resolve,reject)=>{
    const tx = db.transaction(STORE,'readwrite');
    tx.objectStore(STORE).put(record);
    tx.oncomplete = ()=> resolve();
    tx.onerror = (e)=> reject(e.target.error);
  });
}

function dbBulkPut(records){
  return new Promise((resolve,reject)=>{
    const tx = db.transaction(STORE,'readwrite');
    const store = tx.objectStore(STORE);
    for(const r of records) store.put(r);
    tx.oncomplete = ()=> resolve();
    tx.onerror = (e)=> reject(e.target.error);
  });
}

function dbDelete(id){
  return new Promise((resolve,reject)=>{
    const tx = db.transaction(STORE,'readwrite');
    tx.objectStore(STORE).delete(id);
    tx.oncomplete = ()=> resolve();
    tx.onerror = (e)=> reject(e.target.error);
  });
}

/* ----------------------- Seed loading ----------------------- */

function expandSeedRecord(o){
  const full = {};
  for(const k in o){
    const fk = FIELD_FULL[k] || k;
    full[fk] = o[k];
  }
  // ensure all expected fields exist as strings
  const defaults = ['region','sheet','date','address','landPyeong','buildingPyeong',
    'pricePerPyeong','price','loanInfo','actualInvest','area','businessType',
    'premium','sales','contactPerson','note','expiry','status','rentInfo'];
  for(const f of defaults){ if(full[f]===undefined) full[f]=''; }
  return full;
}

async function maybeSeedDatabase(){
  const count = await dbCount();
  if(count > 0){
    return false; // already seeded
  }
  const seed = window.__SEED_DATA__ || [];
  setLoadingText(`최초 실행: 매물 ${seed.length.toLocaleString()}건을 불러오는 중입니다...`);
  const BATCH = 1500;
  for(let i=0;i<seed.length;i+=BATCH){
    const batch = seed.slice(i,i+BATCH).map(expandSeedRecord);
    await dbBulkPut(batch);
    setLoadingText(`매물 데이터 불러오는 중... (${Math.min(i+BATCH,seed.length).toLocaleString()} / ${seed.length.toLocaleString()})`);
    await new Promise(r=>setTimeout(r,0)); // yield to UI
  }
  return true;
}

function setLoadingText(t){
  const el = $('#loadingText');
  if(el) el.textContent = t;
}

/* ----------------------- Utilities ----------------------- */

function escapeHtml(s){
  if(s===undefined||s===null) return '';
  return String(s).replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

function genId(){
  return 'P' + Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2,6).toUpperCase();
}

function parseDateSortable(d){
  if(!d) return '';
  // already ISO-ish (YYYY-MM-DD) sorts fine as string
  return d;
}

function debounce(fn, wait){
  let t;
  return (...args)=>{ clearTimeout(t); t=setTimeout(()=>fn(...args), wait); };
}

function showToast(msg, isError){
  const t = $('#toast');
  t.textContent = msg;
  t.classList.toggle('error', !!isError);
  t.classList.add('show');
  clearTimeout(t._timer);
  t._timer = setTimeout(()=> t.classList.remove('show'), 2400);
}

/* ----------------------- Column definitions per type ----------------------- */

function columnsForType(type){
  const common = [
    { key:'date', label:'일자', width:90 },
    { key:'address', label:'주소', width:260, cls:'cell-addr' },
  ];
  if(type === 'sale'){
    return [
      { key:'region', label:'지역', width:90 },
      ...common,
      { key:'landPyeong', label:'대지', width:60 },
      { key:'buildingPyeong', label:'건물', width:60 },
      { key:'price', label:'금액(만원)', width:100, mono:true },
      { key:'contactPerson', label:'매도인/문의', width:130 },
      { key:'note', label:'비고', width:220, cls:'cell-note' },
      { key:'status', label:'상태', width:70, badge:true },
    ];
  }
  if(type === 'jeonse' || type === 'wolse'){
    return [
      ...common,
      { key:'price', label: type==='wolse' ? '보증금/월세' : '전세금(만원)', width:130, mono:true },
      { key:'contactPerson', label:'연락처', width:150 },
      { key:'note', label:'비고', width:240, cls:'cell-note' },
      { key:'expiry', label:'만기일', width:90 },
      { key:'status', label:'상태', width:70, badge:true },
    ];
  }
  if(type === 'sanga'){
    return [
      ...common,
      { key:'businessType', label:'업종', width:90 },
      { key:'price', label:'금액', width:110, mono:true },
      { key:'premium', label:'권리금', width:90, mono:true },
      { key:'area', label:'평수', width:70 },
      { key:'sales', label:'매출액', width:90 },
      { key:'contactPerson', label:'연락처', width:140 },
      { key:'note', label:'비고', width:200, cls:'cell-note' },
      { key:'status', label:'상태', width:70, badge:true },
    ];
  }
  if(type === 'apt'){
    return [
      ...common,
      { key:'price', label:'금액(만원)', width:110, mono:true },
      { key:'contactPerson', label:'연락처', width:150 },
      { key:'note', label:'비고', width:260, cls:'cell-note' },
      { key:'status', label:'상태', width:70, badge:true },
    ];
  }
  if(type === 'buyer'){
    return [
      { key:'region', label:'지역', width:90 },
      ...common,
      { key:'price', label:'금액', width:100, mono:true },
      { key:'rentInfo', label:'전월세', width:100 },
      { key:'contactPerson', label:'매수인', width:160 },
      { key:'note', label:'비고', width:220, cls:'cell-note' },
    ];
  }
  if(type === 'inquiry'){
    return [
      ...common,
      { key:'price', label:'금액', width:100, mono:true },
      { key:'contactPerson', label:'연락처', width:160 },
      { key:'note', label:'내용/비고', width:280, cls:'cell-note' },
      { key:'status', label:'상태', width:70, badge:true },
    ];
  }
  return common;
}

/* ----------------------- Rendering ----------------------- */

function renderTabs(){
  const wrap = $('#tabGroup');
  wrap.innerHTML = '';
  for(const t of TYPE_DEFS){
    const btn = document.createElement('button');
    btn.className = 'tab-btn' + (t.key===currentType ? ' active' : '');
    const count = allRecords.filter(r=>r.type===t.key).length;
    btn.innerHTML = `${t.label}<span class="tab-count">${count.toLocaleString()}</span>`;
    btn.addEventListener('click', ()=>{
      currentType = t.key;
      selectedId = null;
      closeDetail();
      populateFilterOptions();
      renderTabs();
      renderTable();
    });
    wrap.appendChild(btn);
  }
}

function populateFilterOptions(){
  const records = allRecords.filter(r=>r.type===currentType);
  const statuses = Array.from(new Set(records.map(r=>r.status).filter(Boolean))).sort();
  const regions = Array.from(new Set(records.map(r=>r.region).filter(Boolean))).sort();

  const sf = $('#statusFilter');
  const prevS = sf.value;
  sf.innerHTML = '<option value="">전체 상태</option>' + statuses.map(s=>`<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join('');
  sf.value = statuses.includes(prevS) ? prevS : '';
  statusFilterVal = sf.value;

  const rf = $('#regionFilter');
  const prevR = rf.value;
  if(regions.length > 1 && regions.length < 200){
    rf.style.display = '';
    rf.innerHTML = '<option value="">전체 지역</option>' + regions.map(r=>`<option value="${escapeHtml(r)}">${escapeHtml(r)}</option>`).join('');
    rf.value = regions.includes(prevR) ? prevR : '';
    regionFilterVal = rf.value;
  } else {
    rf.style.display = 'none';
    regionFilterVal = '';
  }
}

const NUMERIC_SORT_KEYS = new Set(['price','landPyeong','buildingPyeong','pricePerPyeong','actualInvest','premium']);

function extractLeadingNumber(v){
  if(v===undefined||v===null) return null;
  const s = String(v).replace(/,/g,'');
  const m = s.match(/-?\d+(\.\d+)?/);
  if(!m) return null;
  return parseFloat(m[0]);
}

function getFilteredSorted(){
  let list = allRecords.filter(r=>r.type===currentType);

  if(statusFilterVal) list = list.filter(r=>r.status===statusFilterVal);
  if(regionFilterVal) list = list.filter(r=>r.region===regionFilterVal);

  if(searchTerm){
    const q = searchTerm.toLowerCase();
    list = list.filter(r=>{
      return (r.address && r.address.toLowerCase().includes(q)) ||
             (r.contactPerson && r.contactPerson.toLowerCase().includes(q)) ||
             (r.note && r.note.toLowerCase().includes(q)) ||
             (r.region && r.region.toLowerCase().includes(q)) ||
             (r.price && String(r.price).toLowerCase().includes(q));
    });
  }

  const useNumeric = NUMERIC_SORT_KEYS.has(sortKey);

  list.sort((a,b)=>{
    if(useNumeric){
      const an = extractLeadingNumber(a[sortKey]);
      const bn = extractLeadingNumber(b[sortKey]);
      // records without a parsable number always sort to the bottom, regardless of direction
      if(an===null && bn===null) return 0;
      if(an===null) return 1;
      if(bn===null) return -1;
      const cmp = an - bn;
      return sortDir === 'asc' ? cmp : -cmp;
    }
    let av = a[sortKey] ?? '';
    let bv = b[sortKey] ?? '';
    av = String(av); bv = String(bv);
    let cmp = av.localeCompare(bv, 'ko');
    return sortDir === 'asc' ? cmp : -cmp;
  });

  return list;
}

function renderTableHead(){
  const cols = columnsForType(currentType);
  const row = $('#tableHeadRow');
  row.innerHTML = cols.map(c=>{
    const arrow = sortKey===c.key ? `<span class="sort-arrow">${sortDir==='asc'?'▲':'▼'}</span>` : '';
    return `<th data-key="${c.key}" style="width:${c.width}px">${c.label}${arrow}</th>`;
  }).join('');
  $$('#tableHeadRow th').forEach(th=>{
    th.addEventListener('click', ()=>{
      const key = th.dataset.key;
      if(sortKey === key){ sortDir = sortDir==='asc' ? 'desc' : 'asc'; }
      else { sortKey = key; sortDir = 'asc'; }
      renderTable();
    });
  });
}

function statusBadgeClass(status){
  if(status === '완료') return 'badge-완료';
  if(status === '미') return 'badge-미';
  if(status === '보류') return 'badge-보류';
  return 'badge-default';
}

function renderTable(){
  renderTableHead();
  const cols = columnsForType(currentType);
  const list = getFilteredSorted();
  const tbody = $('#tableBody');
  const empty = $('#emptyState');

  if(list.length === 0){
    tbody.innerHTML = '';
    empty.style.display = '';
  } else {
    empty.style.display = 'none';
    const rows = [];
    for(const r of list){
      const cells = cols.map(c=>{
        let val = r[c.key] ?? '';
        let inner;
        if(c.badge){
          inner = val ? `<span class="badge ${statusBadgeClass(val)}">${escapeHtml(val)}</span>` : '';
        } else if(c.mono){
          inner = `<span class="mono">${escapeHtml(val)}</span>`;
        } else {
          inner = escapeHtml(val);
        }
        return `<td class="${c.cls||''}" title="${escapeHtml(val)}">${inner}</td>`;
      }).join('');
      rows.push(`<tr data-id="${r.id}" class="${r.id===selectedId?'selected':''}">${cells}</tr>`);
    }
    tbody.innerHTML = rows.join('');
    $$('#tableBody tr').forEach(tr=>{
      tr.addEventListener('click', ()=> openDetail(tr.dataset.id));
    });
  }

  $('#statTotal').textContent = allRecords.length.toLocaleString();
  $('#footLeft').textContent = `삼화부동산 매물장 · 오프라인 저장(IndexedDB) · 현재 탭 ${list.length.toLocaleString()}건 표시`;
}

/* ----------------------- Detail / Edit panel ----------------------- */

function fieldsForType(type){
  // returns [{key,label,type:'text'|'textarea'}]
  const F = {
    region: {label:'지역'}, date:{label:'일자'}, address:{label:'주소', wide:true},
    landPyeong:{label:'대지(평)'}, buildingPyeong:{label:'건물(평)'},
    pricePerPyeong:{label:'평당가(만원)'}, price:{label:'금액(만원)'},
    loanInfo:{label:'융자여부'}, actualInvest:{label:'실투금(만원)'},
    rentInfo:{label:'전,월세'}, area:{label:'평수'}, businessType:{label:'업종'},
    premium:{label:'권리금'}, sales:{label:'매출액'},
    contactPerson:{label:'연락처/매도인/매수인'}, expiry:{label:'만기일'},
    status:{label:'상태', select:['','미','완료','보류']},
    note:{label:'비고', textarea:true, wide:true},
  };
  const order = {
    sale: ['region','date','address','landPyeong','buildingPyeong','pricePerPyeong','rentInfo','loanInfo','price','actualInvest','contactPerson','status','note'],
    jeonse: ['date','address','price','contactPerson','expiry','status','note'],
    wolse: ['date','address','price','contactPerson','expiry','status','note'],
    sanga: ['date','address','businessType','price','premium','area','sales','contactPerson','status','note'],
    apt: ['date','address','price','contactPerson','status','note'],
    buyer: ['region','date','address','landPyeong','buildingPyeong','pricePerPyeong','rentInfo','loanInfo','price','actualInvest','contactPerson','note'],
    inquiry: ['date','address','price','contactPerson','status','note'],
  };
  const keys = order[type] || Object.keys(F);
  return keys.map(k=>({key:k, ...F[k]}));
}

function openDetail(id){
  selectedId = id;
  renderTable(); // refresh selected highlight
  const rec = allRecords.find(r=>r.id===id);
  if(!rec) return;
  showDetailPanel(rec, false);
}

function closeDetail(){
  selectedId = null;
  $('#detailPanel').classList.add('hidden');
  renderTable();
}

function showDetailPanel(rec, isNew){
  const panel = $('#detailPanel');
  panel.classList.remove('hidden');
  $('#detailTitle').textContent = isNew ? '새 매물 등록' : `매물 상세 · ${TYPE_MAP[rec.type]?.label||rec.type}`;

  const fields = fieldsForType(rec.type);
  const body = $('#detailBody');
  body.innerHTML = fields.map(f=>{
    const val = escapeHtml(rec[f.key] ?? '');
    if(f.select){
      const opts = f.select.map(o=>`<option value="${escapeHtml(o)}" ${rec[f.key]===o?'selected':''}>${o||'(미지정)'}</option>`).join('');
      return `<div class="field-group"><label>${f.label}</label><select data-field="${f.key}">${opts}</select></div>`;
    }
    if(f.textarea){
      return `<div class="field-group"><label>${f.label}</label><textarea data-field="${f.key}" rows="4">${val}</textarea></div>`;
    }
    return `<div class="field-group"><label>${f.label}</label><input type="text" data-field="${f.key}" value="${val}"></div>`;
  }).join('');

  const footer = $('#detailFooter');
  footer.innerHTML = `
    <button class="btn btn-danger" id="deleteRecBtn" ${isNew?'style="display:none"':''}>삭제</button>
    <span style="flex:1"></span>
    <button class="btn btn-ghost" id="cancelEditBtn">취소</button>
    <button class="btn btn-primary" id="saveRecBtn">저장</button>
  `;

  $('#saveRecBtn').addEventListener('click', ()=> saveDetail(rec, isNew));
  $('#cancelEditBtn').addEventListener('click', ()=>{ if(isNew) closeDetail(); else closeDetail(); });
  if(!isNew){
    $('#deleteRecBtn').addEventListener('click', ()=> confirmDelete(rec.id));
  }
}

async function saveDetail(rec, isNew){
  const fields = fieldsForType(rec.type);
  const updated = { ...rec };
  for(const f of fields){
    const el = document.querySelector(`[data-field="${f.key}"]`);
    if(el) updated[f.key] = el.value.trim();
  }
  if(!updated.address && !updated.note && !updated.contactPerson){
    showToast('주소, 연락처, 비고 중 최소 하나는 입력해 주세요.', true);
    return;
  }
  try{
    await dbPut(updated);
    if(isNew){
      allRecords.unshift(updated);
    } else {
      const idx = allRecords.findIndex(r=>r.id===updated.id);
      if(idx>-1) allRecords[idx] = updated;
    }
    showToast(isNew ? '새 매물이 등록되었습니다.' : '저장되었습니다.');
    selectedId = updated.id;
    renderTabs();
    populateFilterOptions();
    renderTable();
  } catch(e){
    console.error(e);
    showToast('저장 중 오류가 발생했습니다.', true);
  }
}

function confirmDelete(id){
  const modal = $('#confirmModal');
  modal.classList.remove('hidden');
  $('#confirmTitle').textContent = '매물 삭제';
  $('#confirmMsg').textContent = '이 매물을 삭제하시겠습니까? 삭제 후에는 복구할 수 없습니다.';
  const ok = $('#confirmOk');
  const cancel = $('#confirmCancel');
  const cleanup = ()=>{
    modal.classList.add('hidden');
    ok.removeEventListener('click', onOk);
    cancel.removeEventListener('click', onCancel);
  };
  const onOk = async ()=>{
    try{
      await dbDelete(id);
      allRecords = allRecords.filter(r=>r.id!==id);
      showToast('삭제되었습니다.');
      closeDetail();
      renderTabs();
      populateFilterOptions();
      renderTable();
    } catch(e){
      console.error(e);
      showToast('삭제 중 오류가 발생했습니다.', true);
    }
    cleanup();
  };
  const onCancel = ()=> cleanup();
  ok.addEventListener('click', onOk);
  cancel.addEventListener('click', onCancel);
}

function openNewRecordForm(){
  const blank = {
    id: genId(), type: currentType, region:'', sheet:'', date:'', address:'',
    landPyeong:'', buildingPyeong:'', pricePerPyeong:'', price:'', loanInfo:'',
    actualInvest:'', area:'', businessType:'', premium:'', sales:'',
    contactPerson:'', note:'', expiry:'', status:'', rentInfo:''
  };
  // default today's date
  const d = new Date();
  blank.date = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  selectedId = null;
  showDetailPanel(blank, true);
}

/* ----------------------- Export ----------------------- */

function exportCurrentTab(){
  const list = getFilteredSorted();
  const cols = columnsForType(currentType);
  const header = cols.map(c=>c.label).join(',');
  const rows = list.map(r=> cols.map(c=>{
    let v = r[c.key] ?? '';
    v = String(v).replace(/"/g,'""');
    if(v.includes(',') || v.includes('\n')) v = `"${v}"`;
    return v;
  }).join(','));
  const csv = '\uFEFF' + [header, ...rows].join('\n');
  const blob = new Blob([csv], {type:'text/csv;charset=utf-8;'});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const typeLabel = TYPE_MAP[currentType]?.label || currentType;
  a.href = url;
  a.download = `삼화부동산_${typeLabel}_${Date.now()}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  showToast(`${typeLabel} ${list.length.toLocaleString()}건을 CSV로 내보냈습니다.`);
}

/* ----------------------- Clock ----------------------- */

function tickClock(){
  const d = new Date();
  const days = ['일','월','화','수','목','금','토'];
  const str = `${d.getFullYear()}.${String(d.getMonth()+1).padStart(2,'0')}.${String(d.getDate()).padStart(2,'0')} (${days[d.getDay()]}) ${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`;
  $('#clock').textContent = str;
}

/* ----------------------- Event wiring ----------------------- */

function wireEvents(){
  $('#searchInput').addEventListener('input', debounce((e)=>{
    searchTerm = e.target.value.trim();
    renderTable();
  }, 180));

  $('#statusFilter').addEventListener('change', (e)=>{
    statusFilterVal = e.target.value;
    renderTable();
  });
  $('#regionFilter').addEventListener('change', (e)=>{
    regionFilterVal = e.target.value;
    renderTable();
  });

  $('#addBtn').addEventListener('click', openNewRecordForm);
  $('#detailClose').addEventListener('click', closeDetail);
  $('#exportBtn').addEventListener('click', exportCurrentTab);

  document.addEventListener('keydown', (e)=>{
    if(e.key === 'Escape'){
      if(!$('#confirmModal').classList.contains('hidden')){
        $('#confirmCancel').click();
      } else if(!$('#detailPanel').classList.contains('hidden')){
        closeDetail();
      }
    }
  });
}

/* ----------------------- Init ----------------------- */

async function init(){
  wireEvents();
  tickClock();
  setInterval(tickClock, 30000);

  try{
    db = await openDB();
    await maybeSeedDatabase();
    allRecords = await dbGetAll();
  } catch(e){
    console.error('DB init failed', e);
    showToast('데이터베이스 초기화에 실패했습니다. 브라우저 설정을 확인해 주세요.', true);
  }

  renderTabs();
  populateFilterOptions();
  renderTable();

  $('#loadingOverlay').classList.add('hidden');
}

init();

})();
