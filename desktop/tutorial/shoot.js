// Takes the tutorial's screenshots (steps.js) of the board view at phone size, with the phone's side of it mocked,
// and notes where each button is (marks.json). Needs Playwright: node shoot.js, then python3 build.py.
const http=require('http'),fs=require('fs'),path=require('path');
const {chromium}=require('playwright');
const ROOT=process.argv[2]||path.join(__dirname,'../bookscan/chess_app'),HERE=__dirname,OUT=HERE+'/shots';
const T=Date.parse('2026-12-20T10:00:00Z')/1000;
const files=[['Openings/Italian Game_ first steps.pgn','italian.pgn'],['Openings/Open games for attackers.pgn','evans.pgn'],['Endgames/Rook endings workbook.pgn'],['Endgames/Pawn endings from scratch.pgn'],['Middlegame/Pawn structure basics.pgn'],['Tactics/Mating patterns.pgn']]
 .map(([p,f],i)=>({path:p,f,size:f?fs.statSync(HERE+'/'+f).size:240000+i*51000,changed:T-i*86400*9,added:T-i*86400*9}));
const mime={'.js':'text/javascript','.css':'text/css','.html':'text/html','.wasm':'application/wasm'};
fs.mkdirSync(OUT,{recursive:true});
const srv=http.createServer((q,r)=>{const u=new URL(q.url,'http://x');
 const j=o=>{r.setHeader('Content-Type','application/json');r.end(JSON.stringify(o))};
 if(u.pathname==='/api/pgns')return j(srv.folder?{server:true,folder:true,files:files.map(({f,...x})=>x)}:{server:false,files:[]});
 if(u.pathname==='/api/pgns/file'){const f=files.find(x=>x.path===u.searchParams.get('path'));return r.end(fs.readFileSync(HERE+'/'+(f?.f||'evans.pgn')))}
 if(u.pathname.startsWith('/api/'))return j({server:false});
 const p=path.join(ROOT,u.pathname==='/'?'index.html':path.normalize(u.pathname));
 if(!fs.existsSync(p)||fs.statSync(p).isDirectory()){r.statusCode=404;return r.end()}
 r.setHeader('Content-Type',mime[path.extname(p)]||'application/octet-stream');r.end(fs.readFileSync(p))});
(async()=>{
 await new Promise(r=>srv.listen(0,r));const base='http://localhost:'+srv.address().port+'/?theme=light';
 const b=await chromium.launch();const ctx=await b.newContext({viewport:{width:412,height:860},deviceScaleFactor:2,hasTouch:true,isMobile:true,locale:'en-GB'});
 await ctx.addInitScript(process_version=>{
  self.BookscanHost={keepAwake(){},saveStart:()=>1,saveChunk:()=>'',saveEnd:()=>'',downloadName:()=>'',openDownloads(){},shareDownload(){}};
  self.BookscanSync={put(){}};
  // the phone's own Stockfish, played by the one in the page: only then the settings show cores and memory
  let w;self.BookscanEngine={about:()=>'{"there":true,"cores":8,"memory":8000}',send:l=>w.postMessage(l),start(run){w=new Worker('engine/stockfish-18-lite-single.js');w.onmessage=e=>bookscanEngine(run,[String(e.data)]);setTimeout(()=>bookscanEngine(run,[],'started'))}};
  self.ChessApp={info:()=>JSON.stringify({name:'Chess Books',version:process_version,nas:null,source:'github.com/nannolo45/bookscan'}),hasIncoming:()=>false,incoming:()=>'[]',pairingLink:()=>null,connect(){},disconnect(){},chooseFolder(){},check(){},updateState(){},install(){},share(){}};
 },process.argv[3]||'0.1.72');
 const p=await ctx.newPage();p.setDefaultTimeout(6000);p.on('pageerror',e=>console.log('PAGEERR',e.message));
 const data=fs.existsSync(HERE+'/marks.json')?JSON.parse(fs.readFileSync(HERE+'/marks.json')):{};
 const wait=ms=>p.waitForTimeout(ms);
 // marks: [selector | {s,text,nth}]; clip: optional selector pair
 const shot=async(name,marks=[],clip)=>{
  await p.evaluate(()=>document.querySelector('#toast').classList.remove('show'));await wait(350);
  const c=clip||{x:0,y:0,width:412,height:860},m=[];
  for(const x of marks){const o=typeof x==='string'?{s:x}:x;let l=p.locator(o.s);if(o.text)l=l.filter({hasText:o.text});l=l.locator('visible=true').nth(o.nth||0);
   const r=await l.boundingBox({timeout:2500}).catch(()=>null);
   if(!r||r.y+r.height/2>c.y+c.height||r.y+r.height/2<c.y){console.log('MISSING',name,JSON.stringify(o),r&&r.y);m.push(null);continue}
   m.push([r.x-c.x,r.y-c.y,r.width,r.height].map(v=>+v.toFixed(1)));}
  await p.screenshot({path:`${OUT}/${name}.png`,clip:c});data[name]={w:c.width,h:c.height,m};};
 const click=(s,o={})=>{let l=p.locator(s);if(o.text)l=l.filter({hasText:o.text});return l.locator('visible=true').nth(o.nth||0).click()};
 const move=async(bd,f,t)=>{const r=await p.locator(bd+' cg-board').boundingBox(),sq=r.width/8,fl=await p.locator(bd+' .cg-wrap,'+bd).first().evaluate(e=>!!(e.closest('.orientation-black')||e.querySelector('.orientation-black')));
  for(const s of[f,t]){let x=s.charCodeAt(0)-97,y=8-+s[1];if(fl){x=7-x;y=7-y}await p.mouse.click(r.x+(x+.5)*sq,r.y+(y+.5)*sq);await wait(150)}await wait(450)};
 const top=async s=>{await p.locator(s).first().evaluate(e=>e.scrollIntoView({block:'start'}))};
 await require(HERE+'/steps.js')({p,shot,click,move,wait,top,base,srv,HERE});
 fs.writeFileSync(HERE+'/marks.json',JSON.stringify(data));
 await b.close();srv.close();
})().catch(e=>{console.error(e);process.exit(1)});
