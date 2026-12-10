import test from 'node:test';
import assert from 'node:assert/strict';
import {foundation,serviceInput,findingContext} from '../lib/foundation.mjs';
const id='11111111-1111-4111-8111-111111111111',owner='owner',p={id,website:'https://example.org',business_name:'Workshop'};
const s={url:p.website,id},r={generated_at:'2026-12-09',signals:[{finding_id:'title',title:'Missing title',finding_type:'confirmed_issue',evidence:{url:p.website}}]};
test('profiles validate required name and bound descriptive fields',()=>{
 assert.throws(()=>serviceInput({name:' '}));assert.throws(()=>serviceInput({name:'SEO',skills:'x'.repeat(1001)}));
 assert.equal(serviceInput({name:' Design '}).name,'Design');
});
test('reports retain dated evidence and reject unrelated sites or invented findings',()=>{
 const context=findingContext(p,s,r,'title');assert.deepEqual(context.evidence,r.signals[0].evidence);assert.equal(context.date,r.generated_at);
 assert.throws(()=>findingContext(p,{...s,url:'https://other.org'},r,'title'));assert.throws(()=>findingContext(p,s,r,'other'));
});
test('saving edited pitch loads owned prospect, scan and service and snapshots evidence',async()=>{
 const writes=[];await foundation({path:'drafts',method:'POST',owner,input:{kind:'pitch',finding_id:'title',service_id:id,scan_id:id,prospect_id:id,channel:'Email',content:'Edited message'},db:async(table,options)=>{
 if(options.body){writes.push(options.body);return [];}assert.equal(new URLSearchParams(options.query).get('user_id'),'eq.owner');return [table==='external_prospects'?p:{name:'Design'}];},scan:async(path,user)=>{assert.equal(user,owner);return {status:200,data:{scan:s,report:r}};}});
 assert.equal(writes[0].content,'Edited message');assert.equal(writes[0].context.finding,'Missing title');
});
test('unknown prospect cannot generate a prompt or access scan',async()=>{
 await assert.rejects(foundation({path:'generate',method:'POST',owner,input:{prospect_id:id},db:async()=>[]}),{status:404});
});

test('fix and outreach generation use stored evidence, enforce quota and reject malformed drafts',async t=>{
  const env=process.env.GROQ_API_KEY;
  process.env.GROQ_API_KEY='fixture';
  t.after(()=>{if(env===undefined)delete process.env.GROQ_API_KEY;else process.env.GROQ_API_KEY=env;});
  let generated='Editable draft',calls=0;
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    calls++;
    const request=JSON.parse(options.body);
    assert.match(JSON.stringify(request.messages),/Missing title/);
    return Response.json({choices:[{message:{content:JSON.stringify({content:generated})}}]});
  });
  const args={path:'generate',method:'POST',owner,input:{prospect_id:id,service_id:id,scan_id:id,finding_id:'title',channel:'Email',kind:'fix'},db:async table=>[table==='external_prospects'?p:{name:'Design'}],scan:async()=>({status:200,data:{scan:s,report:r}}),reserve:async user=>assert.equal(user,owner)};
  for(const kind of ['fix','pitch']){
    args.input.kind=kind;
    assert.equal((await foundation(args)).content,'Editable draft');
  }
  generated=42;
  await assert.rejects(foundation(args),{status:502});
  await assert.rejects(foundation({...args,reserve:async()=>{throw Object.assign(Error('Quota reached'),{status:429});}}),{status:429});
  assert.equal(calls,3);
});
