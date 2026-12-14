// จำลอง Google Apps Script (SpreadsheetApp, CacheService ฯลฯ) ในเบราว์เซอร์ เพื่อทดสอบ cloud/Code.gs โดยไม่ต้องต่อ Google
(function(){
 const sheets={};
 function mkSheet(name){const d=[];const S={name,d,
  getRange(a,b,nr,nc){if(typeof a==="string")return{setNumberFormat(){},setValues(){}};nr=nr||1;nc=nc||1;
   return{setValues(v){for(let i=0;i<nr;i++){while(d.length<a+i)d.push([]);for(let j=0;j<nc;j++)d[a-1+i][b-1+j]=String(v[i][j]);}},
    setValue(x){while(d.length<a)d.push([]);d[a-1][b-1]=String(x);},getValue(){return (d[a-1]||[])[b-1]??"";},getValues(){const o=[];for(let i=0;i<nr;i++){o.push([]);for(let j=0;j<nc;j++)o[i].push((d[a-1+i]||[])[b-1+j]??"");}return o;},setNumberFormat(){}};},
  appendRow(r){d.push(r.map(x=>String(x)));},deleteRow(i){d.splice(i-1,1);},setFrozenRows(){},
  getDataRange(){return{getValues:()=>d.map(r=>r.slice())};}};return S;}
 const SS={getId:()=>"SS1",getUrl:()=>"https://docs.google.com/spreadsheets/d/SS1",getSheetByName:n=>sheets[n]||null,insertSheet:n=>(sheets[n]=mkSheet(n))};
 window.SpreadsheetApp={create:()=>SS,openById:()=>SS,getActiveSpreadsheet:()=>SS};
 const props={};window.PropertiesService={getScriptProperties:()=>({getProperty:k=>props[k]??null,setProperty:(k,v)=>{props[k]=v;}})};
 window.__gasSheets=sheets;
 const cache={};window.CacheService={getScriptCache:()=>({get:k=>cache[k]??null,put:(k,v)=>{cache[k]=v;},remove:k=>{delete cache[k];},removeAll:a=>{a.forEach(k=>delete cache[k]);}})};
 window.LockService={getScriptLock:()=>({waitLock(){},tryLock(){return true;},releaseLock(){}})};
 let n=0;const toBytes=s=>Array.from(new TextEncoder().encode(String(s)));
 const dig=a=>{let h1=0x811c9dc5,h2=0x1234567;for(const x of a){h1=Math.imul(h1^(x&255),16777619)>>>0;h2=Math.imul(h2^(x&255),2246822519)>>>0;}const o=[];for(let i=0;i<32;i++)o.push(((i%2?h1:h2)>>>((i*3)%24))&255);return o;};
 window.Utilities={getUuid:()=>"u"+(++n).toString(36)+Math.random().toString(36).slice(2,10)+"-x",DigestAlgorithm:{SHA_256:1},Charset:{UTF_8:1},
  computeDigest:(alg,v)=>dig(Array.isArray(v)?v:toBytes(v)),base64Encode:a=>btoa(String.fromCharCode(...a.map(x=>x&255))),newBlob:s=>({getBytes:()=>toBytes(s)})};
 window.ContentService={MimeType:{JSON:1},createTextOutput:t=>({setMimeType(){return this;},getContent:()=>t})};
 window.Logger={log:m=>{window.__gasLog=(window.__gasLog||[]).concat(m);}};
})();
