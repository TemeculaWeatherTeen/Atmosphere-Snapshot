/* Historical event archive: Level II and Level III are collected independently. */
"use strict";
(() => {
  const $ = id => document.getElementById(id);
  const pad = n => String(n).padStart(2,"0");
  const ymd = d => d.getUTCFullYear()+pad(d.getUTCMonth()+1)+pad(d.getUTCDate());
  const doy = d => String(Math.floor((Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate())-Date.UTC(d.getUTCFullYear(),0,1))/86400000)+1).padStart(3,"0");
  const products = ["N0B","N0G","N0S","N0C","N0H","N0X","NCR","NET","DVL","NST","NHI","NTV"];
  const stationsUrl = "https://api.weather.gov/radar/stations?stationType=WSR-88D";
  async function timedFetch(url,options={}){const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),20000);try{return await fetch(url,{...options,signal:controller.signal});}catch(e){if(e.name==="AbortError")throw Error("Request timed out after 20 seconds");throw e;}finally{clearTimeout(timer);}}
  async function json(url){const r=await timedFetch(url,{headers:{Accept:"application/geo+json,application/json"}});if(!r.ok)throw Error("HTTP "+r.status+" "+url);return r.json();}
  async function xml(url){const r=await timedFetch(url);if(!r.ok)throw Error("HTTP "+r.status);const t=await r.text(),d=new DOMParser().parseFromString(t,"text/xml");return [...d.getElementsByTagName("Contents")].map(x=>({key:x.getElementsByTagName("Key")[0]?.textContent,size:+(x.getElementsByTagName("Size")[0]?.textContent||0)})).filter(x=>x.key&&x.size);}
  async function download(url){const r=await timedFetch(url);if(!r.ok)throw Error("HTTP "+r.status);return r.arrayBuffer();}
  const say = s => { const l=$("log");l.style.display="block";l.textContent+=s+"\n";l.scrollTop=l.scrollHeight; };
  const inside=(lat,lon,cLat,cLon,km)=>{const a=Math.sin((lat-cLat)*Math.PI/360)**2+Math.cos(lat*Math.PI/180)*Math.cos(cLat*Math.PI/180)*Math.sin((lon-cLon)*Math.PI/360)**2;return 12742*Math.asin(Math.sqrt(a))<=km;};
  async function run(){
    const localDate=$("hist-date").value, hour12=+$("hist-hour").value, minute=+$("hist-minute").value, ampm=$("hist-ampm").value;
    const lat=+$("hist-lat").value, lon=+$("hist-lon").value, radius=+$("hist-radius").value;
    if(!localDate||!hour12||!Number.isFinite(minute)||!Number.isFinite(lat)||!Number.isFinite(lon)||!Number.isFinite(radius)||radius<=0){alert("Enter a valid local date, time, center latitude/longitude, and radius.");return;}
    const [ly,lm,ld]=localDate.split("-").map(Number), hour24=(hour12%12)+(ampm==="PM"?12:0);
    const target=new Date(ly,lm-1,ld,hour24,minute,0,0);
    if(Number.isNaN(target.getTime())){alert("Invalid local date and time.");return;}
    const date=target.toISOString().slice(0,10), start=new Date(date+"T00:00:00Z"), targetHour=target.getUTCHours();
    const windowStart=new Date(target.getTime()-3*3600000).toISOString().replace(".000","");
    const windowEnd=new Date(target.getTime()+3*3600000).toISOString().replace(".000","");
    const localLabel=target.toLocaleString()+" ("+(Intl.DateTimeFormat().resolvedOptions().timeZone||"local time")+")";
    const btn=$("history-run");btn.disabled=true;$("log").textContent="";
    const angular=radius/6371.0088,latDelta=angular*180/Math.PI,lonDelta=Math.asin(Math.max(-1,Math.min(1,Math.sin(angular)/Math.cos(lat*Math.PI/180))))*180/Math.PI;
    const bounds={north:Math.min(85.051129,lat+latDelta),south:Math.max(-85.051129,lat-latDelta),east:lon+lonDelta,west:lon-lonDelta};
    const zip=new JSZip(),manifest={archive_type:"historical_event",selected_local_time:localLabel,selected_time_utc:target.toISOString(),utc_date:date,utc_hour:targetHour,archive_window_utc:{start:windowStart,end:windowEnd},center:{lat,lon},radius_km:radius,bounds,created_utc:new Date().toISOString(),files:{},sources:{},missing:[],errors:[]};
    const fail=(source,e)=>{manifest.errors.push(source+": "+e.message);say("FAILED "+source+": "+e.message);};
    const save=async(path,url,desc)=>{try{const data=await download(url);zip.file(path,data,{compression:"STORE"});manifest.files[path]=desc;return true;}catch(e){fail(path,e);return false;}};
    say("Historical archive for "+localLabel+"; UTC "+target.toISOString()+", centered "+lat+","+lon+" ±"+radius+" km.");
    // NWS warning archive: use IEM's date-indexed NWS text product archive for VTEC products.
    try{
      const u="https://mesonet.agron.iastate.edu/cgi-bin/afos/retrieve.py?pil=ALL&sdate="+windowStart+"&edate="+windowEnd+"&limit=9999&fmt=text";
      const r=await timedFetch(u);if(!r.ok)throw Error("HTTP "+r.status);const t=await r.text();
      zip.file("warnings/iem_afos_"+date+".txt",t);manifest.files["warnings/iem_afos_"+date+".txt"]="IEM AFOS text archive for the selected ±3-hour UTC window; includes available warning and discussion text products.";
    }catch(e){fail("IEM warning/text archive",e);}
    // SPC mesoscale discussions: retrieve MCD products for the selected date; retain full text and an index.
    try{
      const u="https://mesonet.agron.iastate.edu/cgi-bin/afos/retrieve.py?pil=MCD&sdate="+windowStart+"&edate="+windowEnd+"&limit=9999&fmt=text";
      const r=await timedFetch(u);if(!r.ok)throw Error("HTTP "+r.status);const t=await r.text();
      zip.file("mesoscale_discussions/"+date+"_MCD_archive.txt",t);
      const ids=[...t.matchAll(/Mesoscale Discussion\s*#?\s*(\d+)/gi)].map(x=>x[1]);
      zip.file("mesoscale_discussions/index.json",JSON.stringify({date_utc:date,discussion_numbers:[...new Set(ids)],source:"Iowa Environmental Mesonet AFOS archive",text_file:date+"_MCD_archive.txt"},null,2));
      manifest.files["mesoscale_discussions/"+date+"_MCD_archive.txt"]="All MCD text returned by IEM AFOS for the selected ±3-hour UTC window.";
      manifest.files["mesoscale_discussions/index.json"]="MCD number index extracted from the archived discussion text.";
    }catch(e){fail("SPC MCD archive",e);}
    // WPC coded surface frontal positions (CODSUS): archive both standard and high-resolution bulletins independently.
    // ASUS01 is the standard-resolution product; ASUS02 is the higher-resolution product.
    const frontProducts=[{header:"ASUS01",label:"standard"},{header:"ASUS02",label:"high_resolution"}];
    for(const fp of frontProducts){
      try{
        const u="https://mesonet.agron.iastate.edu/cgi-bin/afos/retrieve.py?pil=CODSUS&ttaaii="+fp.header+"&sdate="+windowStart+"&edate="+windowEnd+"&limit=9999&fmt=text";
        const r=await timedFetch(u);if(!r.ok)throw Error("HTTP "+r.status);const t=await r.text();
        const path="surface_analysis/CODSUS_"+fp.label+"_"+date+".txt";
        if(!t.trim()){manifest.missing.push("WPC CODSUS "+fp.header+": no coded surface-front bulletins returned for selected date.");continue;}
        zip.file(path,t);manifest.files[path]="WPC Coded Surface Frontal Positions (CODSUS), "+fp.label+" resolution, archived as raw NWS text; includes frontal boundaries and may include troughs and pressure centers.";
        say("Surface fronts "+fp.header+": archived "+(t.match(/ASUS0[12]/g)||[]).length+" bulletin header(s).");
      }catch(e){fail("WPC surface fronts CODSUS "+fp.header,e);}
    }
    // Also preserve the original WPC surface-analysis chart archive link for reference.
    zip.file("surface_analysis/source.txt","WPC Surface Analysis Archive: https://www.wpc.ncep.noaa.gov/archives/web_pages/sfc/sfc_archive_maps.php\\nCODSUS text bulletins above preserve coded frontal positions; they are not raster screenshots.\\n");
    manifest.files["surface_analysis/source.txt"]="Source and format notes for the WPC surface analysis archive.";
    // GLM full-day files; GLM is satellite optical groups/events/flashes, not ground-based stroke data.
    try{
      const base="https://noaa-goes19.s3.amazonaws.com/GLM-L2-LCFA/"+start.getUTCFullYear()+"/"+doy(start)+"/";
      let files=[];for(let h=targetHour;h<=targetHour;h++){const prefix=base+pad(h)+"/";try{files.push(...await xml(prefix+"?list-type=2"));}catch(e){manifest.missing.push("GLM hour "+pad(h)+": "+e.message);}}
      say("GLM: "+files.length+" objects listed.");
      for(let i=0;i<files.length;i++){const f=files[i],name=f.key.split("/").pop();await save("lightning/GLM-L2-LCFA/"+name,"https://noaa-goes19.s3.amazonaws.com/"+f.key,"GOES-19 GLM Level 2 LCFA NetCDF; satellite optical lightning product, full sector.");if((i+1)%50===0)say("GLM "+(i+1)+"/"+files.length);}
      if(!files.length)manifest.missing.push("No GOES-19 GLM files found/listed for this date (archive coverage may not extend to the date).");
    }catch(e){fail("GLM historical archive",e);}
    // NEXRAD: query stations around the event; archive Level II and Level III independently for each station.
    try{
      const st=await json(stationsUrl),near=st.features.map(f=>({id:f.properties.id,name:f.properties.name,lon:f.geometry.coordinates[0],lat:f.geometry.coordinates[1]})).filter(s=>inside(s.lat,s.lon,lat,lon,radius)).sort((a,b)=>Math.hypot(a.lat-lat,a.lon-lon)-Math.hypot(b.lat-lat,b.lon-lon));
      zip.file("radar/stations.json",JSON.stringify(near,null,2));manifest.files["radar/stations.json"]="WSR-88D stations within the requested radius (station coordinates).";
      say(near.length+" radar stations within "+radius+" km.");
      for(const s of near){
        say("Starting radar station "+s.id+" ("+s.name+").");
        // Level II archive: enumerate each hour's station prefix; this source is independent of L3.
        const id=s.id,level2Base="https://unidata-nexrad-level2.s3.amazonaws.com/";
        let l2=[];
        for(let h=targetHour;h<=targetHour;h++){
          const prefix=date.replaceAll("-","/")+"/"+id+"/"+id+date.replaceAll("-","")+"_"+pad(h);
          try{l2.push(...await xml(level2Base+"?list-type=2&prefix="+encodeURIComponent(prefix)));}catch(e){manifest.missing.push("Level II "+id+" "+pad(h)+"Z: "+e.message);}
        }
        say("Level II "+id+": "+l2.length+" scan files listed.");
        if(!l2.length)manifest.missing.push("Level II "+id+": no scans listed for selected date.");
        for(const f of l2){const n=f.key.split("/").pop();await save("radar/level2/"+id+"/"+n,level2Base+f.key,"Raw NEXRAD Level II volume scan from "+id+".");}
        // Level III is queried independently. Run product listings concurrently so one slow product cannot stall the entire archive.
        const s3=id.slice(1),l3base="https://unidata-nexrad-level3.s3.amazonaws.com/";
        say("Level III "+id+": checking "+products.length+" product types independently...");
        const l3Results=await Promise.all(products.map(async pr=>{
          const prefix=s3+"_"+pr+"_"+start.getUTCFullYear()+"_"+pad(start.getUTCMonth()+1)+"_"+pad(start.getUTCDate())+"_"+pad(targetHour);
          try{return {pr,files:await xml(l3base+"?list-type=2&prefix="+encodeURIComponent(prefix))};}
          catch(e){manifest.missing.push("Level III "+id+" "+pr+" "+pad(targetHour)+"Z: "+e.message);return {pr,files:[]};}
        }));
        for(const result of l3Results){
          if(!result.files.length){manifest.missing.push("Level III "+id+" "+result.pr+": no files listed for selected hour.");continue;}
          say("Level III "+id+" "+result.pr+": "+result.files.length+" file(s).");
          for(const f of result.files){const n=f.key.split("/").pop();await save("radar/level3/"+id+"/"+n,l3base+f.key,"Raw NEXRAD Level III "+result.pr+" product from "+id+".");}
        }
        say("Radar station "+id+" complete: L2 scans "+l2.length+"; L3 queried independently.");
      }
      if(!near.length)manifest.missing.push("No WSR-88D station centers were within the requested radius; increase radius to include more distant radars.");
    }catch(e){fail("NEXRAD historical archive",e);}
    manifest.source_notes={surface_fronts:"WPC CODSUS coded surface frontal position bulletins archived separately at standard ASUS01 and high-resolution ASUS02 resolution when available. The bulletins describe analyzed fronts and may also include troughs and pressure centers.",level2:"Archived independently from the Unidata NEXRAD Level II S3 archive.",level3:"Archived independently from the Unidata NEXRAD Level III S3 archive; not used as a fallback for Level II.",lightning:"GOES GLM measures optical lightning groups, events, and flashes; it is not a ground-based individual stroke network.",coverage:"A missing listing is not proof that the phenomenon did not occur. Historical provider coverage and retention vary."};
    zip.file("manifest.json",JSON.stringify(manifest,null,2));
    zip.file("README.txt","ATMOSPHERE SNAPSHOT — HISTORICAL EVENT\nSelected local time: "+localLabel+"\nSelected UTC time: "+target.toISOString()+"\nArchive window UTC: "+windowStart+" to "+windowEnd+"\nCenter: "+lat+","+lon+"\nRadius: "+radius+" km\n\nLevel II and Level III were queried independently. Missing products are listed in manifest.json.\nGLM is satellite optical lightning data, not ground-network strokes.\nSurface fronts are preserved as raw WPC CODSUS text bulletins at both standard and high resolution when available.\n\nFiles: "+Object.keys(manifest.files).length+"\nMissing listings: "+manifest.missing.length+"\nErrors: "+manifest.errors.length+"\n");
    say("Building ZIP...");
    const blob=await zip.generateAsync({type:"blob",compression:"DEFLATE"});
    const a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download="atmosphere_history_"+target.toISOString().replace(/[:.]/g,"-")+".zip";a.click();
    say("Finished: "+Object.keys(manifest.files).length+" files, "+manifest.missing.length+" missing listings, "+manifest.errors.length+" errors.");
    btn.disabled=false;
  }
  window.addEventListener("DOMContentLoaded",()=>{
    const bar=$("bar");if(!bar)return;
    const panel=document.createElement("div");panel.id="history-panel";panel.style.cssText="display:none;position:absolute;z-index:20;left:50%;top:12px;transform:translateX(-50%);background:#111;border:1px solid #888;border-radius:10px;padding:14px;max-width:95vw;color:white;box-shadow:0 4px 24px #000";
    const tz=Intl.DateTimeFormat().resolvedOptions().timeZone||"your local time zone";
    panel.innerHTML='<b>Historical event archive (your local time)</b><div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;align-items:end"><label>Date <input id="hist-date" type="date"></label><label>Time <select id="hist-hour"></select> : <select id="hist-minute"></select> <select id="hist-ampm"><option>AM</option><option>PM</option></select></label><label>Center latitude <input id="hist-lat" type="number" step="0.001" value="33.4936" style="width:95px"></label><label>Longitude <input id="hist-lon" type="number" step="0.001" value="-117.1484" style="width:105px"></label><label>Radius km <input id="hist-radius" type="number" min="10" max="500" value="150" style="width:65px"></label><button id="history-run">Archive time</button><button id="history-close">Close</button></div><small style="display:block;margin-top:8px">Time is entered in '+tz+'. Radar and GLM are collected for the corresponding UTC hour; warnings, MCDs and surface bulletins use a ±3-hour UTC window.</small>';
    document.body.appendChild(panel);
    const b=document.createElement("button");b.id="history-button";b.textContent="History";b.type="button";bar.appendChild(b);
    b.onclick=()=>{panel.style.display=panel.style.display==="none"?"block":"none";};
    $("history-close").onclick=()=>panel.style.display="none";
    $("history-run").onclick=run;
    for(let h=1;h<=12;h++) $("hist-hour").add(new Option(String(h),String(h)));
    for(let m=0;m<60;m+=5) $("hist-minute").add(new Option(pad(m),String(m)));
    const d=new Date();$("hist-date").value=d.getFullYear()+"-"+pad(d.getMonth()+1)+"-"+pad(d.getDate());
    const h=d.getHours();$("hist-hour").value=String(h%12||12);$("hist-minute").value=String(Math.floor(d.getMinutes()/5)*5);$("hist-ampm").value=h>=12?"PM":"AM";
  });
})();