(() => {
  const fields={name:'Service name',description:'Description',audience:'Target audience',skills:'Skills',selling_points:'Selling points',pricing:'Starting price (optional)',tone:'Preferred tone'};
  const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const option=(value,label)=>'<option value="'+esc(value)+'">'+esc(label)+'</option>';
  async function request(url,method='GET',body){
    const response=await fetch(url,{method,headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined});
    const data=await response.json();
    if(!response.ok)throw Error(data.error?.message||'Request failed. Please retry.');
    return data;
  }
  const endpoint='/api/foundation/';
  let selectedProspect;
  window.openFoundationProspect=id=>{selectedProspect=id;setView('intelligence');};
  const nav=document.querySelector('.nav');
  const names={intelligence:'Opportunity Intelligence',services:'My Services',studio:'Outreach Studio'};
  for(const [key,name] of Object.entries(names)){
    const button=document.createElement('button');button.className='nav-item';button.dataset.view=key;button.textContent=name;nav.append(button);titles[key]=name;
  }
  window.foundationView=function(){
    const view=currentView;
    queueMicrotask(()=>{const root=document.querySelector('#foundation');if(root)mount(root,view);});
    return '<section class="page panel" id="foundation"><h1>'+names[view]+'</h1><p role="status">Loading…</p><div class="field" data-body></div></section>';
  };
  async function mount(root,view){
    const body=root.querySelector('[data-body]'),status=root.querySelector('[role=status]');
    const q=s=>body.querySelector(s);
    let busy=false;
    async function run(action){
      if(busy)return;busy=true;body.inert=true;status.textContent='Working…';
      try{await action();if(status.textContent==='Working…')status.textContent='';}
      catch(e){status.textContent=e.message;}
      finally{body.inert=false;busy=false;}
    }
    await run(async()=>{
      const profiles=await request(endpoint+'services');
      if(view==='services'){
        body.innerHTML='<label>Choose service<select id="profile">'+option('','New service')+profiles.map(p=>option(p.id,p.name)).join('')+'</select></label><form>'+Object.entries(fields).map(([k,v])=>'<label>'+v+'<input name="'+k+'" maxlength="'+(k==='name'?160:1000)+'" '+(k==='name'?'required':'')+'></label>').join('')+'<button class="primary-btn">Save service</button> <button type="button" id="remove">Delete service</button></form>';
        q('#profile').onchange=()=>{const p=profiles.find(p=>p.id===q('#profile').value);for(const k in fields)q('form').elements[k].value=p?.[k]||'';};
        q('form').onsubmit=e=>{e.preventDefault();run(async()=>{const id=q('#profile').value;await request(endpoint+'services'+(id?'/'+id:''),id?'PATCH':'POST',Object.fromEntries(new FormData(q('form'))));await mount(root,view);status.textContent='Service saved.';});};
        q('#remove').onclick=()=>{const id=q('#profile').value;if(id&&confirm('Delete this service?'))run(async()=>{await request(endpoint+'services/'+id,'DELETE');await mount(root,view);});};return;
      }
      const prospects=(await request('/api/prospects')).filter(p=>p.website);
      if(!prospects.length){body.textContent='Add a business with a website in CRM to get started.';return;}
      body.innerHTML='<label>Prospect<select id="prospect">'+prospects.map(p=>option(p.id,p.business_name)).join('')+'</select></label><button id="inspect" class="soft-btn">Analyze website</button> <button id="load" class="soft-btn">View latest report</button><div id="report"></div><h3>Saved drafts</h3><div id="history"></div>';
      const chosen=()=>prospects.find(p=>p.id===q('#prospect').value);
      if(prospects.some(p=>p.id===selectedProspect))q('#prospect').value=selectedProspect;
      async function history(){const rows=await request(endpoint+'drafts?prospect='+chosen().id);q('#history').innerHTML=rows.map(d=>'<details><summary>'+esc(d.kind)+' · '+esc(d.created_at)+'</summary><p>'+esc(d.content)+'</p></details>').join('')||'No saved drafts yet.';}
      q('#prospect').onchange=()=>run(async()=>{selectedProspect=chosen().id;q('#report').replaceChildren();await history();});
      async function report(start){
        q('#report').replaceChildren();
        const p=chosen(),url=new URL(p.website);url.hash='';
        const scans=(await request('/api/websignal/scans')).items||[];
        let scan=scans.find(s=>new URL(s.url).href===url.href && (!start||['queued','running'].includes(s.status)||(s.status==='completed' && Date.now()-Date.parse(s.created_at)<3600000)));
        if(!scan&&start)scan=await request('/api/prospects/'+p.id+'/website-scan','POST',{});
        if(!scan){status.textContent='No report yet. Select Analyze website.';return;}
        if(scan.status!=='completed'){status.textContent='Scan '+scan.status+'. '+(scan.status_message||'')+' Select View latest report for an update.';return;}
        const {report:r}=await request('/api/websignal/scans/'+scan.id+'/report');
        const signals=r.signals.filter(s=>['confirmed_issue','possible_recommendation'].includes(s.finding_type)&&Object.keys(s.evidence||{}).length);
        q('#report').innerHTML='<h2>'+esc(p.business_name)+'</h2><p>'+esc(scan.url)+' · '+esc(r.generated_at)+'</p><p>'+esc(r.overview.status_note||'')+'</p>';
        if(r.limitations?.length)q('#report').insertAdjacentHTML('beforeend','<details><summary>Inspection limits</summary><ul>'+r.limitations.map(v=>'<li>'+esc(v)+'</li>').join('')+'</ul></details>');
        if(!signals.length){status.textContent='No evidence-backed findings in the inspected pages.';return;}
        q('#report').insertAdjacentHTML('beforeend','<label>Finding<select id="finding">'+signals.map(s=>option(s.finding_id,s.title)).join('')+'</select></label><div id="facts"></div><label>Service<select id="service">'+option('','Choose a service')+profiles.map(p=>option(p.id,p.name)).join('')+'</select></label><label>Channel<select id="channel">'+['Email','LinkedIn','Business message'].map(v=>option(v,v)).join('')+'</select></label><label>Tone override<input id="tone" maxlength="100"></label><button id="fix">Generate Fix Prompt</button> <button id="pitch">Generate pitch</button><div id="editor"></div>');
        function facts(){const s=signals.find(s=>s.finding_id===q('#finding').value),o=r.opportunities.find(o=>o.signal_types.includes(s.signal_type));q('#facts').innerHTML='<p>'+esc(s.finding_type.replaceAll('_',' '))+' · '+esc(s.severity)+' severity · Confidence '+esc(s.confidence)+'</p><p>'+esc(s.description)+'</p><details><summary>Supporting evidence</summary><pre style="white-space:pre-wrap;overflow-wrap:anywhere">'+esc(JSON.stringify(s.evidence,null,2))+'</pre></details><p>'+esc(o?.inferred_implication||'Business impact needs review.')+'</p><p>'+esc(o?.service||'Review with the business')+' · '+esc(o?.potential_opportunity||'Confirm the finding on the source page.')+'</p>';q('#editor').replaceChildren();}
        q('#finding').onchange=facts;facts();
        for(const kind of ['pitch','fix'])q('#'+kind).onclick=()=>run(async()=>{
          const input={kind,prospect_id:p.id,scan_id:scan.id,finding_id:q('#finding').value,service_id:q('#service').value,channel:q('#channel').value,tone:q('#tone').value};
          if(kind==='pitch'&&!input.service_id)throw Error('Choose a service. Create one in My Services if needed.');
          const draft=await request(endpoint+'generate','POST',input);
          q('#editor').innerHTML='<label>Edit draft<textarea rows="12"></textarea></label><button id="copy">Copy</button> <button id="save">Save to prospect</button>';
          q('textarea').value=draft.content;q('#copy').onclick=()=>run(async()=>{await navigator.clipboard.writeText(q('textarea').value);status.textContent='Copied.';});
          q('#save').onclick=()=>run(async()=>{await request(endpoint+'drafts','POST',{...input,content:q('textarea').value});q('#save').disabled=true;await history();status.textContent='Draft saved.';});
        });
      }
      q('#inspect').onclick=()=>run(()=>report(true));q('#load').onclick=()=>run(()=>report(false));await history();
    });
  }
})();
