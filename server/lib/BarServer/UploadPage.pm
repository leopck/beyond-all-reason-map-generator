package BarServer::UploadPage;
# The page where the owner adds and chooses maps. The key comes from the part of the link after #, which browsers
# do not send by themselves.

use v5.34;
use warnings;
use feature 'signatures';
no warnings 'experimental::signatures';

my $HTML = do { local $/ = undef; <DATA> };

sub html() { return $HTML }

1;

__DATA__
<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Maps on your server</title>
<style>
  body { max-width: 34rem; margin: 3rem auto; padding: 0 1rem; font: 16px/1.5 system-ui, sans-serif; color: #e6edf3; background: #0f141b; }
  label { display: block; padding: 2.5rem 1rem; border: 2px dashed #3b4654; border-radius: 8px; text-align: center; cursor: pointer; }
  label:hover, label.over, label:has(:focus-visible) { border-color: #4f9cf5; }
  input { position: absolute; opacity: 0; width: 1px; }
  ul { padding: 0; list-style: none; }
  li { display: flex; align-items: center; justify-content: space-between; gap: 1rem; min-height: 2.6rem; }
  button { padding: .3rem 1rem; border: 0; border-radius: 6px; font: inherit; color: #fff; background: #2f6fd0; cursor: pointer; }
  .bad { color: #ff8f8f; }
  .good { color: #7ddf9a; }
</style>
<h1>Maps on your server</h1>
<p>Players get the maps automatically. The room switches to a new map within two minutes, and to one that it already has
at once. During a game it waits for the end.</p>
<label id="drop">Choose .sd7 files or drop them here<input id="files" type="file" accept=".sd7" multiple></label>
<ul id="results" aria-live="polite"></ul>
<ul id="maps"></ul>
<script>
  const drop = document.getElementById('drop');
  const input = document.getElementById('files');
  const results = document.getElementById('results');
  const maps = document.getElementById('maps');
  const headers = { 'X-Upload-Key': location.hash.slice(1) };

  function addLine(list, text, kind = '') {
    const line = list.appendChild(document.createElement('li'));
    line.textContent = text;
    line.className = kind;
    return line;
  }

  async function showMaps() {
    const response = await fetch('/maps', { headers });
    if (!response.ok) {
      results.replaceChildren();
      addLine(results, await response.text(), 'bad');
      return;
    }
    maps.replaceChildren();
    for (const { name, chosen } of await response.json()) {
      const line = addLine(maps, name);
      if (chosen) {
        line.append(Object.assign(document.createElement('span'), { className: 'good', textContent: 'Chosen' }));
        continue;
      }
      const button = line.appendChild(Object.assign(document.createElement('button'), { type: 'button', textContent: 'Play' }));
      button.addEventListener('click', async () => {
        await fetch(`/chosen-map?name=${encodeURIComponent(name)}`, { method: 'POST', headers });
        await showMaps();
      });
    }
  }

  function upload(file) {
    return new Promise((done) => {
      const line = addLine(results, file.name);
      const show = (text, kind = '') => { line.textContent = `${file.name}: ${text}`; line.className = kind; };
      const request = new XMLHttpRequest();
      request.open('POST', `/maps?name=${encodeURIComponent(file.name)}`);
      request.setRequestHeader('X-Upload-Key', headers['X-Upload-Key']);
      request.upload.onprogress = (event) => show(`${Math.floor((event.loaded / event.total) * 100)} %`);
      request.onload = () => {
        if (request.status === 200) show('added', 'good');
        else show(request.responseText.trim(), 'bad');
        done();
      };
      request.onerror = () => { show('the connection failed', 'bad'); done(); };
      request.send(file);
    });
  }

  async function uploadAll(files) {
    for (const file of files) await upload(file);
    await showMaps();
  }

  input.addEventListener('change', () => { uploadAll([...input.files]); input.value = ''; });
  drop.addEventListener('dragover', (event) => { event.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (event) => {
    event.preventDefault();
    drop.classList.remove('over');
    uploadAll([...event.dataTransfer.files]);
  });
  showMaps();
</script>
