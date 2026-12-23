import json,os,sys
from html import escape as e
from PIL import Image
H=os.path.dirname(os.path.abspath(__file__)); D=json.load(open(H+'/marks.json'))
# Makes the tutorial from the screenshots and button positions of shoot.js. Without --web: for the app, into chess_app/help.
WEB='--web' in sys.argv; SITE=H+'/web' if WEB else H+'/../bookscan/chess_app/help'; os.makedirs(SITE+'/img',exist_ok=True)
VERSION=sys.argv[sys.argv.index('--web')+1] if WEB else ''
FONTS='<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Source+Sans+3:wght@400;600;700&family=Source+Serif+4:wght@600&display=swap">\n' if WEB else ''
ABOUT=f'This tutorial covers version {VERSION}. ' if WEB else ''
MORE=' <a href="https://github.com/nannolo45/bookscan/releases/download/latest/ChessBooks.apk">Download Chess Books for Android</a>.' if WEB else ''
# (id, name in the menu, heading, intro, [figure or note]); figure: (shot, caption, [(button, what it does)])
S=[
('start','Open a book','Put your first book in',"Chess Books opens PGN, EPUB and PDF files. Everything stays on your phone, and it works without a connection.",[
 ('first','The library the first time you open the app',[
  ('Open PGN, EPUB or PDF','Pick one or more files from your phone. A saved .zip of books opens here too.'),
  ('Paste text','For moves you copied from a website or a message.'),
  ('Open the sample lesson','A short built-in book with a famous game and four exercises. Good for trying things out.'),
  ('Tutorial','What you are reading now. The <b>?</b> at the top of every screen opens it too.'),
  ('Choose a folder with PGN files','Pick a folder on your phone and every PGN in it appears in your books.'),
  ('New','Starts an empty opening repertoire. You can leave this for later.')]),
 'Once you have books, this dark block hides behind the <b>Add a book</b> button. You can also open or share a PGN from another app straight into Chess Books. PDFs that are only photos of pages can’t be read.']),
('read','Read','Read a book on the board',"Tap any move in the text and the board jumps to it. That is the heart of the app.",[
 ('book-text','The lower half: the book',[
  ('A move in the text','Tap it to see the position. The move you are on is blue.'),
  ('Book, Moves, Train','The same book in three ways: its text, its move tree, and exercises made from it.'),
  ('Left arrow','Previous section.'),
  ('Contents','Shows the chapter you are in. Tap it for the whole list.'),
  ('Right arrow','Next section.'),
  ('Large text','Gives the whole screen to the text.')]),
 ('book-board','The upper half: the board',[
  ('Chess piece','Back to your library.'),
  ('Settings of this book','Change its title. For EPUB and PDF books, also the letters it uses for the pieces.'),
  ('?','This tutorial, open at the chapter for the screen you are on.'),
  ('⏮','Start of the game.'),('◀','One move back.'),('▶','One move forward.'),('⏭','End of the line.'),
  ('⇅','Turn the board around.'),
  ('Engine','Switch Stockfish on or off.'),
  ('✎ Annotate','Write your own note on this move, with words and moves.'),
  ('+ Repertoire','Add this line to the openings you play. It shows ✓ when the move is already in there.')]),
 ('split','More room for the text, or for the board',[
  ('The bar','Drag it up for more text, or down for a bigger board. The app remembers it. Double-tap it to go back to normal.')]),
 ('contents','The contents list',[
  ('A page of the book','Tap one to go there. Courses are grouped by chapter, and long lists get a search box.'),
  ('✕','Close the list.')])]),
('large','Large text','Read with large text',"For long explanations, let the text fill the screen. The board comes back small when you tap a move.",[
 ('reading','The large reading view, after tapping a move',[
  ('A−','Smaller text.'),('A+','Larger text. The app remembers the size.'),
  ('Shrink','Back to the normal screen with the big board.'),
  ('A move','Tap it to bring up the small board.'),
  ('◀','One move back.'),('▶','One move forward.'),
  ('✕','Put the small board away and keep reading.')])]),
('engine','Engine','Ask Stockfish',"Tap Engine and Stockfish looks at the position on the board. It runs on your phone, without a connection.",[
 ('engine','Stockfish switched on',[
  ('Engine','Blue means it is on. Tap again to stop it and save battery.'),
  ('Score bar','The more white in the bar, the better White stands.'),
  ('Best line','The score comes first. Plus is good for White, minus is good for Black, and # means mate. Swipe the line sideways to see more of it, or tap a move to play up to it on the board. The next best lines are below.'),
  ('Lichess ↗','Opens this position on lichess.org, in your browser.'),
  ('Engine settings','How long it thinks, how many lines it shows, and more. The text on the left says how deep it has looked so far.')]),
 ('engine-set','Engine settings',[
  ('Lines shown','From 1 to 5. Fewer lines let it look deeper in the same time.'),
  ('Time for each position','How long it keeps thinking, from 5 seconds to 5 minutes.'),
  ('Processor cores','More is faster, but warms the phone and uses more battery.'),
  ('Memory','64 MB is fine for most positions. More helps with long thinking times.'),
  ('Ask Lichess first','Shows the deep analysis Lichess has stored for well-known positions, mostly openings. It needs a connection, and sends the positions you look at to lichess.org. For any other position Stockfish runs on your phone.'),
  ('Save','Starts again with the new settings.')]),
 'The pale blue arrow on the board is Stockfish’s favourite move.']),
('moves','Your notes','Try moves and write notes',"Drag a piece, or tap it and then tap a square. Try whatever you like: moves you only explore are forgotten when you go back to the book. To keep them, tap <b>✎ Annotate</b>.",[
 ('mine','While you explore a move that is not in the book',[
  ('✎ Annotate','Starts a note with the moves you just tried.'),
  ('Back','Returns to the book. Nothing is saved.')]),
 'You can also tap <b>✎ Annotate</b> first, on any move of the book, and then play. Every move you play goes into the note until you tap Done.',
 ('note','Writing a note',[
  ('✕','Closes the note without saving the changes.'),
  ('Done','Saves the note in the book.'),
  ('Colour','Give each kind of note its own colour, so you can find it again.'),
  ('A move in the note','Tap it to go to that position. Then play a different move to add a variation, also inside another variation.'),
  ('✎','Splits the line after this move, so you can write something there.'),
  ('⌫','Takes back the last move of this line.'),
  ('Your words','Tap here to type.')]),
 ('note-text','Your note in the book’s text',[
  ('Your note','It has the colour you chose, so you can tell it from the book’s own words.'),
  ('Your move','Tap it to see it on the board. There you can also delete the note.'),
  ('✎','Change the note.')]),
 ('moves','The Moves tab',[
  ('Game','Tap to choose another game or page of this book.'),
  ('My notes','A list of all your notes in this book.'),
  ('Your move','Moves in your notes have the colour of the note.'),
  ('The book’s move','Bold is the main line, indented is a side line. Tap any move to go there.')]),
 ('mynotes','The list of your notes',[
  ('All','Shows every note.'),('A colour','Shows only the notes of that colour.'),('A note','Tap it to go there in the book.')]),
 'Further down in this tab you can copy the game or the whole book as PGN.']),
('exercises','Exercises','Practise with exercises',"The app turns the book into training. Open a book and tap Train.",[
 ('exercises','The Train tab of a book',[
  ('Train','Exercises, Guess the move and Drill the lines are all here.'),
  ('Practise','Starts a session of up to 20 positions that are due. Solved ones come back after 1, 3, 7, 16 and then 35 days.'),
  ('All exercises','Open the list to pick a single one.')]),
 ('exercise','Solving an exercise: play your move on the board',[
  ('The task','Whose move it is. Below it you see what to look for.'),
  ('Hint','Marks the piece that has to move.'),
  ('Show','Plays the answer for you.'),
  ('Skip','On to the next one.'),
  ('✕','Stops the training.')]),
 'If you use a hint, the exercise comes back soon. If you find another good move, Stockfish checks it and can count it as solved.',
 ('guess','Guess the move: play a whole game as one side',[
  ('Game','Which game from the book.'),('Side','Play as White or as Black.'),('Start','Two points for the book’s move on the first try, one for an equally good one or a second try.'),
  ('Choose a side line','Play one of the book’s side lines instead of the main line.')]),
 ('drilling','While you play: everything is in one bar',[
  ('Score','Your points so far.'),
  ('Lines','Switch to another line of this game.'),
  ('Show','Plays the book’s move for you.'),
  ('✕','Stops and goes back to the Train tab.'),
  ('What happened','The opponent’s move, and under it whether yours was right, with the book’s comments.')]),
 ('drill','Drill the lines: for opening books',[
  ('Lines','Which game or chapter to drill.'),('Side','The side you want to learn.'),('Start','The app plays the opponent and you answer with the book’s moves. Lines you miss come back more often.'),
  ('Choose a side line','Practise a single line.'),
  ('Side lines from comments','The opponent also plays lines that are only mentioned in the book’s comments.'),
  ('The other side answers by itself','Untick it if you want to tap Continue before each answer. It also counts for Guess the move.')])]),
('repertoire','Repertoire','Build your repertoire',"A repertoire is the set of openings you play. You collect it from your books, one line or one chapter at a time.",[
 ('add','After tapping + Repertoire in a book',[
  ('Which repertoire','Choose one you have, or start a new one for White or Black.'),
  ('The least','Only the moves up to where you are.'),
  ('The most','The whole book. The choices between are the full line, the page and the chapter.'),
  ('Add','Puts the moves in. The grey text shows how many are new.')]),
 ('todo','When two books disagree, you choose in To do',[
  ('Position','Tap it to see it on the big board.'),
  ('You play','Keep the move you have now.'),
  ('New','Switch to the new book’s move. The other one stays as an alternative.')])]),
('look','Look it over','Look through and fix it',"Tap a repertoire in the library to open it. It has its own four tabs.",[
 ('rep','The Moves tab of a repertoire',[
  ('Where you are','The moves so far.'),
  ('Moves, Lines, To do, Train','Walk through it, see every line, fix problems, or practise.'),
  ('A move','Tap it to go on with that move.'),
  ('Blue link','Opens the book at the place this move came from. The phone’s Back button brings you back here.'),
  ('✕','Removes the move. It asks once more first.'),
  ('Engine','Stockfish, the same as in a book.'),
  ('Settings of this repertoire','Name, main or secondary, PGN, delete.')]),
 ('rep-new','After playing a move that is not in it yet',[
  ('Add it','Keep the move.'),('Take it back','Forget it.'),
  ('Add the moves I play','Tick this to add every new move without being asked.')]),
 ('gaps','To do: gaps',[
  ('A gap','Your opponent has this move and you have no answer. Tap it, then play your answer on the board.'),
  ('Not needed','Takes it off the list.')]),
 'Further down in To do, <b>Check my moves</b> lets Stockfish look for mistakes in your repertoire. It only warns you. <b>Check my games</b> opens a PGN with games you played and compares them.',
 ('games','To do: your own games',[
  ('Where you left it','You played something else than your repertoire. Tap to see the position.'),
  ('Repeat today','Puts the move you forgot into today’s training.'),
  ('✕','Takes it off the list.'),
  ('Add it','For an opponent’s move you had not covered. Then you choose your answer.')]),
 ('rep-menu','Settings of a repertoire',[
  ('Name','Give it a name you recognise, such as “Italian, quiet”.'),
  ('Add a PGN file','Puts the games of a PGN file straight into this repertoire.'),
  ('Save as PGN','To use it in another chess program.'),
  ('Delete','Removes the whole repertoire. You have to tap twice.')]),
 'You can have several repertoires for one colour. One is the <b>main</b> one, and that is the one you train. In the settings of another one you can tap <b>Train this one for now</b>, and switch back later.']),
('train','Daily training','Train a little every day',"You get 10 new moves a day, and moves you have learnt come back just before you would forget them.",[
 ('train','The Train tab of a repertoire',[
  ('Start','Today’s moves: the ones to repeat and the new ones.'),
  ('Tick box','Untick a chapter to leave it out for now.'),
  ('Chapter name','Tap it to give the chapter another name.')]),
 ('train-limits','At the bottom of the same tab',[
  ('New moves a day','From 0 to 30.'),('At most in one session','A limit for busy days. The rest waits for you.')]),
 ('train-new','A new move: the green arrow shows you what to play',[
  ('Progress','How far you are today.'),
  ('The move','Play it on the board. You are asked for it again a moment later.'),
  ('Stop','End the session. What you did is saved.')]),
 ('train-ask','A question: no arrow this time',[
  ('Show me','If you don’t know it. The move comes back later in the session.'),
  ('Progress','Fills up as you answer.')])]),
('library','Your library','Keep your library tidy',"Everything starts here. Tap the chess piece at the top left to come back from any screen.",[
 ('library-top','The top of the library',[
  ('New','Start another repertoire.'),
  ('Train today’s moves','The quickest way into your daily training.'),
  ('A repertoire','Tap to open it. It shows how many moves wait for today.'),
  ('Carry on with','Opens your last book where you stopped.'),
  ('Add a book','Shows the buttons for opening files again.')]),
 ('library','Your books',[
  ('Add a book','Open another file.'),('Search','Finds books by title.'),
  ('A folder','Shows only the books in it. Folders are your own, and your files are not moved.'),
  ('+ New folder','Swipe the row sideways if you can’t see it.'),
  ('Sort','Order and filter the list.'),
  ('Select','Tick several books at once.'),
  ('A book','Tap to open it.'),
  ('⋮','Folders and more for this book.')]),
 ('select','After tapping Select',[
  ('A ticked book','Tap a book to tick or untick it.'),('All shown','Tick everything in the list.'),
  ('Put in a folder','Choose a folder, or type a new name.'),('Done','Leave without changing anything.')]),
 ('bookmenu','The ⋮ menu of a book',[
  ('Folders','Tick the folders this book belongs in. It can be in more than one.'),
  ('New folder','Type a name to make one here.'),('Save','Keeps your ticks.')]),
 ('sort','Sort and filter',[
  ('Sort by','Date, title, type, author, size and more.'),
  ('Direction','Tap to turn it around.'),
  ('+ Then by…','Add a second or third order, for books that are equal in the first.'),
  ('Show','All books, only opened ones, or only ones you have not opened yet.'),
  ('Apply','Use it now.'),
  ('Save as a new view','Keeps this order under a name. It appears as ★ next to your folders.')]),
 'At the bottom of the library, <b>Find a position in the books on this device</b> searches all your books for a position you paste as FEN.']),
('backup','Backup and updates','Back up, connect and update',"These are at the very bottom of the library. Tap a heading to open it.",[
 ('library-more','Download all my books, and Connect your NAS',[
  ('Save all as files','One .zip in your Downloads folder with your books, notes, folders, repertoires and training. Do this now and then as a backup.'),
  ('Open a saved .zip','Puts it all back, also on another phone.'),
  ('Address','Optional. Only if you run the Bookscan server at home. Its QR code fills this in for you.'),
  ('Token','The server’s password.'),
  ('Connect','Shows the PGN files on your NAS and keeps repertoires the same on all your devices.')]),
 ('updates','When there is a new version',[
  ('Update, at the top','Shows on every screen when a new version is out.'),
  ('Update, under App updates','Does the same. Your books and training stay.')])]),
]
def fig(f):
    shot,cap,labs=f; d=D[shot]; assert len(labs)==len(d['m']),(shot,len(labs),len(d['m']))
    src=f'{H}/shots/{shot}.png'; im=Image.open(src).convert('RGB'); im.save(f'{SITE}/img/{shot}.webp',quality=88,method=4)
    w,h=d['w'],d['h']; out=''; li=''; placed=[]
    for i,((n,t),(x,y,bw,bh)) in enumerate(zip(labs,d['m']),1):
        pad=3; x-=pad;y-=pad;bw+=2*pad;bh+=2*pad
        x0,y0,x1,y1=max(1,x),max(1,y),min(w-1,x+bw),min(h-1,y+bh)
        # the badge sits on a corner of its button, at the first one that is free
        for cx,cy in((x0,y0),(x1,y0),(x0,y1),(x1,y1),((x0+x1)/2,y0),((x0+x1)/2,y1)):
            cx=min(max(cx,13),w-13);cy=min(max(cy,13),h-13)
            if all((cx-a)**2+(cy-b)**2>27**2 for a,b in placed):break
        placed.append((cx,cy)); pc=lambda v,o:f'{100*v/o:.2f}%'
        out+=f'<i class="ring" data-n="{i}" style="left:{pc(x0,w)};top:{pc(y0,h)};width:{pc(x1-x0,w)};height:{pc(y1-y0,h)}"></i><button type="button" class="dot" data-n="{i}" aria-label="{i}: {e(n)}" style="left:{pc(cx,w)};top:{pc(cy,h)}">{i}</button>'
        li+=f'<li data-n="{i}"><b class="num">{i}</b><p><strong>{e(n)}</strong> {t}</p></li>'
    return f'<figure><div class="shot"><img src="img/{shot}.webp" width="{im.width}" height="{im.height}" alt="{e(cap)}" loading="lazy">{out}</div><figcaption><h3>{e(cap)}</h3><ol>{li}</ol></figcaption></figure>'
body=''
for id,nav,h,intro,parts in S:
    body+=f'<section id="{id}"><div class="in"><h2>{e(h)}</h2><p class="lead">{e(intro)}</p>'+''.join(fig(p) if isinstance(p,tuple) else f'<p class="tip">{p}</p>' for p in parts)+'</div></section>\n'
nav=''.join(f'<a href="#{s[0]}">{e(s[1])}</a>' for s in S)
t=open(H+'/template.html').read()
for k,v in dict(NAV=nav,BODY=body,FONTS=FONTS,ABOUT=ABOUT,MORE=MORE).items(): t=t.replace('{{'+k+'}}',v)
open(SITE+'/index.html','w').write(t)
