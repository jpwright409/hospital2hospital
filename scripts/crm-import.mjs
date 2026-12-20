// Authorized import-only operator: no application approvals, alerts or identity
// impersonation. Credentials are accepted solely on hidden terminal stdin.
if(process.argv.slice(2).some(value=>value!=='--execute')){
 console.error('Only --execute is supported. Never pass credentials as arguments.');process.exitCode=1;
}else if(!process.argv.includes('--execute')){
 console.log(JSON.stringify({mode:'configuration only; no connections or imports'}));
}else if(!process.stdin.isTTY||!process.stdin.setRawMode){
 console.error('Use an interactive terminal; credentials must not be shell arguments or files.');process.exitCode=1;
}else{
 try{
  const input=await hiddenInput();
  if(!/^[a-f0-9]{64}$/.test(input.token)||typeof input.sitesToken!=='string'||!input.sitesToken||input.sitesToken.length>2000)throw Error('Invalid credentials');
  const statuses={};let after=null,checked=0,pages=0,approvalsEnabled=false;
  do{
   const response=await fetch('https://babur-solutions-crm.pwright221857.chatgpt.site/api/h2h/sync',{method:'POST',headers:{'content-type':'application/json','x-h2h-sync-key':input.token,'OAI-Sites-Authorization':`Bearer ${input.sitesToken}`},body:JSON.stringify({after}),signal:AbortSignal.timeout(30000),redirect:'error'});
   if(!response.ok)throw Error('Import unavailable');
   const result=await response.json();
   if(!Number.isInteger(result.checked)||result.checked<0||result.checked>25||(result.next!==null&&(typeof result.next!=='string'||!/^[0-9a-f-]{36}$/.test(result.next))))throw Error('Invalid response');
   checked+=result.checked;after=result.next;approvalsEnabled=result.approvals_enabled===true;pages++;
   for(const [key,value]of Object.entries(result.statuses??{})){if(!['pending','approved','rejected','suspended'].includes(key)||!Number.isInteger(value))throw Error('Invalid status count');statuses[key]=(statuses[key]??0)+value;}
   if(pages>1000)throw Error('Import exceeded bounded page count');
  }while(after);
  console.log(JSON.stringify({checked,pages,statuses,approvalsEnabled,historicalAlertsSent:0,applicationDecisionsMade:0}));
 }catch{console.error('CRM import did not complete. Check the deployment, scoped credentials and H2H reviewer access; retrying the import is safe.');process.exitCode=1;}
}
function hiddenInput(){return new Promise((resolve,reject)=>{
 let text='';process.stdin.setRawMode(true);process.stdin.resume();
 const timer=setTimeout(()=>finish(Error('Input expired')),60000);
 function finish(error){clearTimeout(timer);process.stdin.off('data',onData);process.stdin.setRawMode(false);process.stdin.pause();if(error)reject(error);else try{resolve(JSON.parse(text));}catch{reject(Error('Invalid input'));}}
 function onData(chunk){const value=chunk.toString('utf8');if(value.includes('\u0003'))return finish(Error('Cancelled'));text+=value;if(text.length>4096)return finish(Error('Input too long'));if(/[\r\n]/.test(value))finish();}
 process.stdin.on('data',onData);console.log('Ready for CRM import JSON on stdin (input is hidden).');
});}
