module.exports=async({p,shot,click,move,wait,top,base,srv,HERE})=>{
 srv.folder=false;await p.goto(base);await p.waitForSelector('#repNew');await wait(900);
 await shot('first',['label[for=fileIn]','#pasteBtn','#sampleBtn','#tutorialBtn','#folderBtn','#repNew']);
 await click('#pasteBtn');await wait(200);await shot('paste');await click('[data-close]');
 // the sample lesson, for exercises
 await click('#sampleBtn');await p.waitForSelector('#text .mv');await wait(600);
 await click('#homeBtn');srv.folder=true;await p.reload();await wait(900);
 if(await p.locator('#study').isVisible())await click('#homeBtn');
 await p.waitForSelector('.book[data-id]');await wait(700);
 // folders
 for(const n of['Openings','Endgames']){await click('[data-new]');await p.fill('#nameIn',n);await click('#nameForm .primary');await wait(200)}
 for(const [f,ts]of[['Openings',['Italian','attackers']],['Endgames',['Rook','Pawn endings']]]){await click('[data-folder=""]');await click('#pickBtn');for(const t of ts)await click('.bookOpen',{text:t});
  if(f==='Openings')await top('#shelf .shelfHead'),await wait(200),await shot('select',['.book.picked','#pickAll','#pickFile','#pickBtn']);
  await click('#pickFile');await p.locator('#inForm label').filter({hasText:f}).locator('input').check();await click('#inForm .primary');await wait(200)}
 await click('[data-folder=""]');
 // the Italian book
 await click('.bookOpen',{text:'Italian'});await p.waitForSelector('#text .mv');await wait(700);
 await click('#text .mv',{text:'Bc4'});await wait(400);
 await shot('book-board',['#homeBtn','#settingsBtn','#helpBtn','[data-nav=start]','[data-nav=prev]','[data-nav=next]','[data-nav=end]','[data-nav=flip]','#engineBtn','#noteBtn','#repAdd']);
 await shot('book-text',['#pane-book .mv.on','.tabs','#secStepPrev','#secSel','#secStepNext','#readBtn']);
 await click('#secSel');await wait(300);await shot('contents',['.contentsList button','.contentsHead [data-close]']);await click('[data-close]');
 await click('#engineBtn');await p.waitForFunction(()=>/depth (1[4-9]|2\d)/.test(document.querySelector('#engineOut').textContent),null,{timeout:90000});
 await shot('engine',['#engineBtn','#evalBar','#engineOut .pv','[data-a=lichess]','#engineOut [data-a=set]']);
 await click('#engineOut [data-a=set]');await wait(200);await shot('engine-set',['#eLines','#eTime','#eThreads','#eHash','#eLichess','#eOk']);await click('[data-close]');await click('#engineBtn');await click('#text .mv',{text:'Bc4'});
 // the bar between board and text
 const drag=async d=>{const r=await p.locator('#study .splitter').boundingBox(),x=r.x+r.width/2,y=r.y+r.height/2;await p.mouse.move(x,y);await p.mouse.down();await p.mouse.move(x,y+d/2,{steps:4});await p.mouse.move(x,y+d,{steps:4});await p.mouse.up();await wait(400)};
 await drag(-170);await shot('split',['#study .splitter']);await p.locator('#study .splitter').dblclick();await wait(300);
 // own moves and notes
 await move('#board','g8','f6');await move('#board','f3','g5');
 await shot('mine',['#mineNote','#mineDrop']);
 await click('#mineNote');await wait(200);await move('#board','d7','d5');await move('#board','e4','d5');await move('#board','c6','a5');
 await p.locator('#composer textarea').last().fill('Safer than taking on d5.');
 await click('#composer .cLine .mv',{text:'exd5'});await wait(200);await move('#board','f6','d5');
 await click('#composer .cLine .mv',{text:'Ng5'});await wait(300);
 await shot('note',['[data-c=undo]','[data-c=done]','.cDot[data-v=blue]','.cLine .mv','.cLine.on [data-c=split]','.cLine [data-c=back]','#composer textarea >> nth=1']);
 await click('[data-c=done]');await wait(400);
 await p.locator('.myNote').first().evaluate(e=>{const P=document.querySelector('#pane-book');P.scrollTop+=e.getBoundingClientRect().top-P.getBoundingClientRect().top-65});await wait(200);
 await shot('note-text',['.myNote .nText','.myNote .mv','.myNote [data-note]']);
 await click('#text .mv',{text:'Nf3'});await click('#noteBtn');await wait(200);await click('.cDot[data-v=blue]');await p.locator('#composer textarea').first().fill('Develops and attacks e5.');await click('[data-c=done]');await wait(300);
 await click('.tabs [data-tab=moves]');await wait(200);await click('#myNotes');await wait(300);
 await shot('mynotes',['.cColors [data-only=""]','.cColors [data-only=blue]','.noteRow']);await click('[data-close]');
 await shot('moves',['#gameSel','#myNotes','#moves .mv.mine','#moves .mv']);
 await click('.tabs [data-tab=book]');await click('#text .mv',{text:'Bc4'});
 // large reading view
 await click('#readBtn');await wait(400);await click('#text .mv',{text:'Bc5'});await wait(400);
 await shot('reading',['[data-size="-1"]','[data-size="1"]','#readBtn','#text .mv.on','.controls [data-nav=prev]','.controls [data-nav=next]','#peekClose']);
 await click('#peekClose');await click('#readBtn');
 await click('#settingsBtn');await wait(200);await shot('settings',['#sTitle','#sSave']);await click('[data-close]');
 // add to a repertoire
 await click('#text .mv',{text:'c3',nth:1});await wait(300);await click('#repAdd');await wait(300);
 await shot('add',['#aTo','.repWhat label:first-child','.repWhat label:last-child','#aOk']);
 await p.locator('[name=aw][value=chapter]').check();await click('#aOk');await wait(600);
 // a second book that disagrees
 await click('#homeBtn');await wait(400);await click('.bookOpen',{text:'attackers'});await p.waitForSelector('#text .mv');await wait(500);
 await click('#text .mv',{text:'b4'});await click('#repAdd');await wait(200);await p.locator('[name=aw][value=line]').check();await click('#aOk');await wait(500);
 await shot('conflict',['#aDecide']);await click('#aDecide');await wait(500);
 await shot('todo',['.repDecide .mini','[data-choose]',{s:'[data-choose]',nth:1}]);
 await click('[data-choose]');await wait(300);
 await click('#repTabs [data-tab=moves]');await click('#repControls [data-nav=start]');
 for(const s of['e4','e5','Nf3','Nc6','Bc4'])await click('.repSan',{text:s});await wait(400);
 await shot('rep',['#repStatus','#repTabs','.repSan','.repMove .link','[data-del]','#repEngine','#settingsBtn']);
 await move('#repBoard','g7','g6');await shot('rep-new',['[data-do=add]','[data-do=undo]','#repAuto']);await click('[data-do=add]');await wait(400);
 await click('#repTabs [data-tab=decide]');await wait(300);await shot('gaps',['[data-gap]','[data-skip]']);
 await click('#repTabs [data-tab=lines]');await wait(200);await shot('lines',['[data-line]']);
 // own games
 await click('#repTabs [data-tab=decide]');await p.setInputFiles('#gamesIn',HERE+'/mygames.pgn');await p.waitForSelector('#gForm');await click('#gForm .primary');await wait(600);
 await p.locator('.repGame').first().evaluate(e=>e.parentElement.scrollTop+=e.getBoundingClientRect().top-e.parentElement.getBoundingClientRect().top-60);await wait(200);
 await shot('games',['[data-game]','[data-gdo]','[data-gdrop]',{s:'[data-gdo]',nth:1}]);
 // training
 await click('#repTabs [data-tab=train]');await p.evaluate(()=>{document.querySelector('#repPane').scrollTop=0});await wait(300);await shot('train',['[data-do=train]','[data-chapter]','[data-rename]']);
 await p.evaluate(()=>{document.querySelector('#repPane').scrollTop=1e5});await wait(200);await shot('train-limits',['[data-limit=fresh]','[data-limit=most]'],{x:0,y:520,width:412,height:340});
 await click('[data-do=train]');await p.waitForFunction(()=>/New:/.test(document.querySelector('#repPane').textContent));await wait(500);
 await shot('train-new',['.trainBar','#repPane p b','[data-do=stop]']);
 for(let i=0;i<60;i++){await wait(250);const st=await p.evaluate(()=>document.querySelector('#repPane').textContent);
  if(/Your move\./.test(st))break;
  const m=st.match(/New: \d+\.+(\S+?)\. /);if(!m)continue;
  const mv=await p.evaluate(async san=>{const {Chess}=await import('./js/../lib/chess.js');const t=document.querySelector('#repStatus b')?.textContent||'';const c=new Chess();for(const s of t.replace(/\d+\.+/g,' ').split(/\s+/).filter(Boolean))c.move(s);const r=c.move(san);return[r.from,r.to]},m[1]);
  await move('#repBoard',...mv);}
 await shot('train-ask',['[data-do=tell]','.trainBar']);
 await click('[data-do=stop]');await wait(200);
 await click('#settingsBtn');await wait(200);await shot('rep-menu',['#rName','label[for=rFile]','#rPgn','#rDel']);await click('#rSave');
 // library
 await click('#homeBtn');await wait(900);await p.evaluate(()=>scrollTo(0,0));await wait(300);
 await shot('library-top',['#repNew','#repToday','#repList .bookOpen','#resume','#addBtn']);
 await top('#shelf .shelfHead');await p.evaluate(()=>scrollBy(0,-70));await wait(300);
 await shot('library',['#addBtn','#find','#chips [data-folder]:nth-child(2)','#chips [data-new]','#sortBtn','#pickBtn','.bookOpen >> nth=2','.bookMenu']);
 await click('.bookMenu',{nth:1});await wait(200);await shot('bookmenu',['#inForm label','#inNew','#inForm .primary']);await click('[data-close]');
 await click('#sortBtn');await wait(200);await click('#sMore');await wait(200);await shot('sort',['[data-field]','[data-dir]','#sMore','#sState','#sOk','#sView']);await click('[data-close]');
 // lower part of the library
 for(const s of['#allBooks','#nas','#updates'])await p.locator(s).evaluate(e=>e.open=true);
 await p.evaluate(()=>window.chessUpdate({state:'available',version:'0.1.67'}));await wait(200);
 await top('#allBooks');await p.evaluate(()=>scrollBy(0,-70));await wait(300);
 await shot('library-more',['#exportLib','label[for=importLib]','#nasUrl','#nasToken','#nasForm .primary']);
 await top('#updates');await p.evaluate(()=>scrollBy(0,-70));await wait(300);
 await shot('updates',['#updHead','#updNow']);
 await p.evaluate(()=>window.chessUpdate({state:'none'}));
 // exercises from the sample lesson
 await p.evaluate(()=>scrollTo(0,0));await click('.bookOpen',{text:'Sample lesson'});await p.waitForSelector('#text .mv');await wait(500);
 await click('.tabs [data-tab=train]');await wait(300);const pt=async(s,d)=>{await p.evaluate(([s,d])=>{const P=document.querySelector('#pane-train');P.scrollTop+=document.querySelector(s).getBoundingClientRect().top-P.getBoundingClientRect().top-d},[s,d]);await wait(200)};
 await pt('#exStart',150);await shot('exercises',['[data-tab=train]','#exStart','.trainGrid details summary']);
 await drag(-150);const low={x:0,y:370,width:412,height:490};await pt('#gGame',130);await shot('guess',['#gGame','#gSide','#gStart','#gLine'],low);await pt('#dGame',70);await shot('drill',['#dGame','#dSide','#dStart','#dLine','#dNotes','#tAuto'],low);await p.locator('#study .splitter').dblclick();await wait(300);await pt('.trainGrid details',100);
 await click('.trainGrid details summary');await click('.exList [data-ex]',{text:'Paul Morphy',nth:0});await wait(600);
 await shot('exercise',['#tPrompt','#tBtns button >> nth=0','#tBtns button >> nth=1','#tBtns button >> nth=2','#tBack']);
 await click('#tBack');await wait(300);await click('#gStart');await p.waitForFunction(()=>document.querySelector('#tPrompt')?.textContent==='Your move');await wait(400);await move('#board','e2','e4');
 await p.waitForFunction(()=>/Opponent played/.test(document.querySelector('#tFb').textContent));await wait(500);
 await shot('drilling',['#tScore','#tBtns button >> nth=0','#tBtns button >> nth=1','#tBack','#tFb']);
};
