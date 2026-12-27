const fs=require('node:fs');const assert=require('node:assert/strict');const {randomUUID}=require('node:crypto');const {chromium}=require('playwright');
(async()=>{const base=process.env.BASE_URL||'http://localhost:3102',browser=await chromium.launch({channel:'chrome',headless:true});try{
 for(const [locale,title,start,alt]of [
  ['en','Card recognition','Start recognition','Recognized card:'],
  ['es','Reconocimiento de cartas','Iniciar reconocimiento','Carta reconocida:'],
  ['fr','Reconnaissance des cartes','Démarrer la reconnaissance','Carte reconnue :'],
  ['de','Kartenerkennung','Erkennung starten','Erkannte Karte:'],
  ['pt','Reconhecimento de cartas','Iniciar reconhecimento','Carta reconhecida:'],
 ]){const context=await browser.newContext({locale:'it-IT'});try{const page=await context.newPage();
  await page.route('**/rest/v1/rooms?*',route=>route.fulfill({json:{settings:{gameType:'Pokemon',matchMode:'ffa'},host_id:null,format:'Test',max_players:2}}));
  await page.addInitScript(url=>{window.__cameraRequests=0;const image=new Image();image.src=url;const ready=new Promise(resolve=>image.onload=resolve);navigator.mediaDevices.enumerateDevices=async()=>[];navigator.mediaDevices.getUserMedia=async()=>{window.__cameraRequests++;await ready;const canvas=document.createElement('canvas');canvas.width=image.naturalWidth;canvas.height=image.naturalHeight;const ctx=canvas.getContext('2d');ctx.drawImage(image,0,0);setInterval(()=>ctx.drawImage(image,0,0),80);window.__stream=canvas.captureStream(12);return window.__stream;};},'data:image/webp;base64,'+fs.readFileSync('.scanner-cache/pokemon/base1-4.webp').toString('base64'));
  await page.goto(`${base}/${locale}?room=${randomUUID()}`);const panel=page.getByRole('region',{name:title,exact:true});await panel.waitFor();
  await page.waitForFunction(()=>window.__cameraRequests===1,null,{timeout:7000});
  await panel.getByRole('button',{name:start,exact:true}).click();await panel.getByRole('heading',{name:'Charizard',exact:true}).waitFor({timeout:60000});assert.equal(await panel.getByAltText(`${alt} Charizard`).count(),1);console.log(locale,'localized room / camera / recognition PASS');
 }finally{await context.close();}}
}finally{await browser.close()}})().catch(error=>{console.error(error);process.exitCode=1;});
