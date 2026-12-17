import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { chromium } from 'playwright';

const root=process.cwd();
const catalog=JSON.parse(fs.readFileSync(path.join(root,'data/catalog.json'),'utf8'));
const dictionary=JSON.parse(fs.readFileSync(path.join(root,'data/dictionary-index.json'),'utf8'));
const word='immersion';
const entry=dictionary.words?.[word];
if(!entry)throw new Error('Missing dictionary fixture: '+word);
for(const locale of ['uk','us']){
  const rel=locale==='uk'?entry.audioLocalUk:entry.audioLocalUs;
  if(!rel)throw new Error('Missing '+locale+' local audio path for '+word);
  const abs=path.resolve(root,rel);
  if(!fs.existsSync(abs))throw new Error('Missing '+locale+' audio file: '+rel);
}

const video=catalog.videos.find(v=>Array.isArray(v.transcript)&&v.transcript.length);
if(!video)throw new Error('No video with transcript available to mount the subtitle word card.');

const mime={
  '.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8',
  '.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8',
  '.mp3':'audio/mpeg','.wav':'audio/wav','.svg':'image/svg+xml'
};
const server=http.createServer((req,res)=>{
  const pathname=decodeURIComponent(new URL(req.url,'http://127.0.0.1').pathname);
  const rel=pathname==='/'?'index.html':pathname.replace(/^\/+/,'');
  const file=path.resolve(root,rel);
  if(!file.startsWith(root+path.sep)&&file!==root){res.writeHead(403);res.end('Forbidden');return;}
  fs.readFile(file,(err,data)=>{
    if(err){res.writeHead(404);res.end('Not found');return;}
    res.writeHead(200,{'Content-Type':mime[path.extname(file)]||'application/octet-stream','Cache-Control':'no-store','Accept-Ranges':'bytes'});
    res.end(data);
  });
});
await new Promise(resolve=>server.listen(4173,'127.0.0.1',resolve));

let browser;
try{
  browser=await chromium.launch({headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
  const page=await browser.newPage();
  const errors=[];
  const audioResponses=[];
  page.on('pageerror',e=>errors.push(String(e)));
  // The test validates the site's audio widget, not YouTube's external iframe.
  // Blocking the iframe also prevents its playback timer from replacing the subtitle DOM mid-click.
  await page.route('https://www.youtube-nocookie.com/**',route=>route.abort());
  await page.route('https://www.youtube.com/**',route=>route.abort());
  await page.route('https://api.freetranscriptapi.com/**',route=>route.abort());
  await page.route('https://youtube-transcript.ai/**',route=>route.abort());
  await page.route('https://translate.googleapis.com/**',route=>route.abort());
  await page.route('https://clients5.google.com/**',route=>route.abort());
  page.on('response',r=>{
    if(new URL(r.url()).pathname.startsWith('/audio/')){
      audioResponses.push({url:r.url(),status:r.status()});
    }
  });

  await page.goto('http://127.0.0.1:4173/index.html#watch/'+encodeURIComponent(video.id),{waitUntil:'domcontentloaded'});
  await page.waitForSelector('.subtitle-list',{timeout:20000});
  await page.evaluate(()=>{
    const v=selectedVideo();
    if(!v||!v.transcript?.length)throw new Error('Selected video transcript not loaded');
    lastSubtitleIndex=0;
    window.__sanmuAudioLast=null;
    openWord('immersion',v.id,String(v.transcript[0].en||''));
  });
  await page.waitForSelector('.vt-dictionary-card',{timeout:10000});

  const card=await page.locator('.vt-dictionary-card').innerText();
  if(!card.includes('immersion'))throw new Error('Dictionary word card did not render');
  if(!card.includes('noun'))throw new Error('Part of speech missing from the card');
  if(!card.includes('沉浸'))throw new Error('Traditional Chinese meaning missing from the card');
  if(!card.includes('UK')||!card.includes('US'))throw new Error('UK/US controls missing');
  if(!card.includes('/'))throw new Error('IPA phonetic transcription missing from the card');

  const playback=[];
  for(const locale of ['uk','us']){
    await page.evaluate(()=>{window.__sanmuAudioLast=null;});
    const label=locale==='uk'?'英式發音':'美式發音';
    const button=page.getByRole('button',{name:label});
    await button.scrollIntoViewIfNeeded();
    await button.click({force:true});
    await page.waitForFunction(()=>{
      const a=document.getElementById('sanmu-pron-audio');
      return !!a && a.readyState>=2 && !a.paused && a.currentTime>0.12 &&
        ['playing','ended'].includes(window.__sanmuAudioLast?.status);
    },null,{timeout:12000});
    const state=await page.evaluate(()=>{
      const a=document.getElementById('sanmu-pron-audio');
      return {status:window.__sanmuAudioLast?.status,url:a.currentSrc||a.src,
        currentTime:a.currentTime,duration:a.duration,readyState:a.readyState,paused:a.paused};
    });
    const expected=locale==='uk'?entry.audioLocalUk:entry.audioLocalUs;
    if(!new URL(state.url).pathname.endsWith('/'+expected))throw new Error(locale+' playback did not use its local asset: '+JSON.stringify(state));
    if(!(state.currentTime>0.12))throw new Error(locale+' audio time did not advance');
    playback.push({locale,...state});
    await page.evaluate(()=>{const a=document.getElementById('sanmu-pron-audio');a.pause();});
  }

  const badResponses=audioResponses.filter(x=>x.status!==200);
  if(badResponses.length)throw new Error('Audio asset HTTP failures: '+JSON.stringify(badResponses));
  if(errors.length)throw new Error('Browser runtime errors: '+errors.join(' | '));

  console.log(JSON.stringify({
    result:'PASS',
    videoId:video.id,
    word,
    wordCard:{hasPOS:card.includes('noun'),hasIPA:card.includes('/'),hasChinese:card.includes('沉浸'),hasUK:true,hasUS:true},
    playback,
    localAudioHttpResponses:audioResponses
  },null,2));
}finally{
  if(browser)await browser.close();
  await new Promise(resolve=>server.close(resolve));
}
