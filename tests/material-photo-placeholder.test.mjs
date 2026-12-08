import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
const placeholder='/assets/material-sem-foto.jpg';
function setup(fail=false){
 const calls=[];
 const api={
  createSignedUrls:async paths=>{calls.push(paths);return fail?{data:null,error:{message:'unavailable'}}:{data:paths.map(path=>({path,signedUrl:`https://signed/${path}`})),error:null};},
  createSignedUrl:async path=>{calls.push(path);return {data:{signedUrl:`https://signed/${path}`},error:null};},
 };
 const exports={};
 vm.runInNewContext(ts.transpileModule(readFileSync(new URL('../src/lib/material-photos.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,{
  exports,URL,console:{warn(){}},require:name=>name==='./material-placeholder'?{DEFAULT_MATERIAL_PHOTO:placeholder}:{supabase:{storage:{from:()=>api}}},
 });
 return {api:exports,calls};
}
test('no-photo ads use the common asset without Storage requests or fake photo rows',async()=>{
 const {api,calls}=setup();
 const input=[{id:'one',fotos_materiais:[]},{id:'two',fotos_materiais:null}];
 const result=await api.attachFirstFoto(input);
 assert.equal(result[0].foto,placeholder);assert.equal(result[1].foto,placeholder);
 assert.equal(input[0].foto,undefined);assert.equal(result[0].fotos_materiais.length,0);
 assert.equal((await api.signAllFotos([])).length,0);assert.equal(calls.length,0);
});
test('real photos and thumbnails stay intact and are signed normally',async()=>{
 const {api,calls}=setup();
 const result=await api.attachFirstFoto([{fotos_materiais:[{url:'original.jpg',thumbnail_url:'thumb.jpg',ordem:0}]},{fotos_materiais:[]}]);
 assert.equal(result[0].foto,'https://signed/thumb.jpg');assert.equal(result[1].foto,placeholder);
 assert.equal(calls.length,1);assert.equal(calls[0][0],'thumb.jpg');
});
test('a signing failure is not misrepresented as an ad submitted without a photo',async()=>{
 const {api}=setup(true);
 const result=await api.attachFirstFoto([{fotos_materiais:[{url:'original.jpg',thumbnail_url:'thumb.jpg',ordem:0}]}]);
 assert.equal(result[0].foto,null);
});
