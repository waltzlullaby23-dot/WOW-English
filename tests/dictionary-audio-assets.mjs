import fs from 'node:fs';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const run=promisify(execFile);
const root=process.cwd();
const data=JSON.parse(fs.readFileSync(path.join(root,'data/dictionary-index.json'),'utf8'));
const entries=Object.values(data.words||{});
const failures=[];
let cursor=0, decoded=0;
const workers=Array.from({length:8},async()=>{
  while(true){
    const i=cursor++;
    if(i>=entries.length)return;
    const item=entries[i];
    const word=String(item.word||'');
    const required=[
      ['POS',item.pos],
      ['ZH',item.definition_zh],
      ['UK IPA',item.ipa_uk||item.phonetic_uk],
      ['US IPA',item.ipa_us||item.phonetic_us],
      ['UK audio path',item.audioLocalUk],
      ['US audio path',item.audioLocalUs]
    ];
    for(const [name,value] of required)if(!String(value||'').trim())failures.push({word,missing:name});
    for(const locale of ['uk','us']){
      const rel=locale==='uk'?item.audioLocalUk:item.audioLocalUs;
      if(!rel)continue;
      const file=path.resolve(root,rel);
      if(!file.startsWith(root+path.sep)||!fs.existsSync(file)){
        failures.push({word,missing:locale+' file',path:rel});continue;
      }
      try{
        const {stderr=''}=await run('ffmpeg',[
          '-hide_banner','-nostats','-i',file,
          '-af','volumedetect','-f','null','-'
        ],{timeout:10000,encoding:'utf8',maxBuffer:1024*1024});
        const match=stderr.match(/mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/i);
        if(!match||Number(match[1])<=-60){
          failures.push({word,missing:locale+' audible waveform',meanVolume:match?.[1]||'not measured'});
        }else decoded++;
      }catch(e){
        failures.push({word,missing:locale+' MP3 decode',error:String(e.message||e).slice(0,220)});
      }
    }
  }
});
await Promise.all(workers);
const result={
  indexedWords:entries.length,
  chinese:entries.filter(x=>String(x.definition_zh||'').trim()).length,
  pos:entries.filter(x=>String(x.pos||'').trim()).length,
  ukIPA:entries.filter(x=>String(x.ipa_uk||x.phonetic_uk||'').trim()).length,
  usIPA:entries.filter(x=>String(x.ipa_us||x.phonetic_us||'').trim()).length,
  decodedPronunciationFiles:decoded,
  expectedPronunciationFiles:entries.length*2,
  failures:failures.slice(0,100),
  failureCount:failures.length
};
console.log(JSON.stringify(result,null,2));
if(failures.length||decoded!==entries.length*2)process.exit(1);
