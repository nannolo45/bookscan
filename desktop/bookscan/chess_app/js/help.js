// The tutorial (help/, made by desktop/tutorial) over the app, opened at the chapter for the screen the reader is on.
// Only in the chess app: its pictures and words are about that one.
let box = null;

export function closeHelp() { if (!box) return false; box.close(); return true; }

export function openHelp(chapter) {
  if (box) return;
  const theme = document.documentElement.style.colorScheme;
  box = document.createElement('dialog'); box.className = 'help'; box.setAttribute('aria-label', 'Tutorial');
  box.innerHTML = '<div class="helpTop"><b>Tutorial</b><button type="button" class="ghost">Close</button></div><iframe title="Tutorial"></iframe>';
  box.querySelector('iframe').src = `help/index.html${/^(light|dark)$/.test(theme) ? '?theme=' + theme : ''}#${chapter}`;
  box.querySelector('button').onclick = closeHelp;
  box.onclose = () => { box.remove(); box = null; };
  document.body.append(box); box.showModal();
}
