"""Shared synthetic registration/order fixture and normalized typed plans."""
HTML=b"""<!doctype html>
<meta charset=utf-8><title>Registration Studio</title>
<style>body{font:16px system-ui;margin:27px;background:#edf2fa;color:#18273a}main{max-width:560px;margin:auto;background:white;padding:24px;border-radius:14px}label{display:block;margin:12px 0}input{padding:9px;border:1px solid #8295ac}button{padding:10px;margin:7px 4px;border:0;border-radius:6px;background:#135dcc;color:white}button:disabled{background:#8295ac}h1{font-size:24px}p{margin:12px 0}[hidden]{display:none!important}</style>
<main><h1>Registration Studio</h1><section id="identity">
<p>Step 1 of 3: attendee details</p><label>Full name <input type="text" id="name"></label>
<label>Email (synthetic) <input type="text" id="email"></label>
<button id="next">Continue</button><p id="validation"></p></section>
<section id="tickets" hidden><p>Step 2 of 3: tickets</p><p id="attendee"></p><p id="count">Quantity: 1</p><p id="price">Total: 25 credits</p>
<button id="plus">Add ticket</button><button id="minus">Remove ticket</button>
<button id="review" disabled>Review order</button><div id="accessories"></div></section>
<section id="checkout" hidden><p>Step 3 of 3: review</p><p id="summary"></p><button id="confirm" disabled>Confirm registration</button><p id="pending"></p></section>
<section id="done" hidden><h2>Registration complete</h2><p id="confirmation"></p><p id="receipts"></p></section>
</main>
<script>
const q=id=>document.getElementById(id);
let name='', email='', count=1, submitted=0;
q('next').onclick=()=>{
 name=q('name').value;email=q('email').value;
 if(!name.trim()||!email.includes('@')){q('validation').textContent='Enter a valid email address';return;}
 q('identity').hidden=true;q('tickets').hidden=false;q('attendee').textContent='Attendee: '+name;
 setTimeout(()=>{const l=document.createElement('label');l.textContent='Access code ';const n=document.createElement('input');n.id='access';n.type='text';n.readOnly=true;l.append(n);q('accessories').append(l);setTimeout(()=>{n.readOnly=false;n.oninput=()=>{q('review').disabled=n.value!=='ACCESS-42';};},250);},350);
};
function calculate(){q('count').textContent='Quantity: '+count;q('price').textContent='Total: '+25*count+' credits';}
q('plus').onclick=()=>{count++;calculate();};q('minus').onclick=()=>{count--;calculate();};
q('review').onclick=()=>{q('tickets').hidden=true;q('checkout').hidden=false;q('summary').textContent=name+' | '+count+' tickets | '+25*count+' credits';setTimeout(()=>q('confirm').disabled=false,650);};
q('confirm').onclick=()=>{submitted++;q('confirm').disabled=true;q('pending').textContent='Processing order';setTimeout(()=>{q('checkout').hidden=true;q('done').hidden=false;q('confirmation').textContent='Confirmed for '+name+' ('+email+')';q('receipts').textContent='Receipts created: '+submitted;},400);};
</script>"""
# Same origin policy: fixture document only; no external requests.
def step(id,kind,url="",selector="",value=""): return dict(id=id,kind=kind,url=url,selector=selector,value=value)
def plan(origin,name="QA Person",case="pass"):
    email=name.lower().replace(" ",".")+"@fixture.invalid"
    rows=[
      step("go","navigate",url=origin+"/index"),
      step("name","fill",selector="#name",value=name),
      step("email-invalid","fill",selector="#email",value="bad"),
      step("continue-invalid","click",selector="#next"),
      step("validation","assert:text",value="Enter a valid email address"),
      step("email","fill",selector="#email",value=email),
      step("continue","click",selector="#next"),
      step("tickets","assert:text",value="Step 2 of 3: tickets"),
      step("access","fill",selector="#access",value="ACCESS-42"),
      step("plus1","click",selector="#plus"),
      step("plus2","click",selector="#plus"),
      step("count3","assert:text",value="Quantity: 3"),
      step("minus","click",selector="#minus"),
      step("count2","assert:text",value="Quantity: 2"),
      step("price","assert:text",value="Total: 50 credits"),
      step("review","click",selector="#review"),
      step("summary","assert:text",value=name+" | 2 tickets | 50 credits"),
      step("confirm","click",selector="#confirm"),
      step("confirmed","assert:text",value="Registration complete"),
      step("recipient","assert:text",value="Confirmed for "+name+" ("+email+")"),
      step("receipts","assert:text",value="Receipts created: 1"),
      step("title","assert:title",value="Registration Studio"),
      step("url","assert:url",value="/index"),
      step("element","assert:element",selector="#confirmation"),
    ]
    if case=="wrong": rows[14]["value"]="Total: 500 credits"
    elif case=="redirect": rows[0]["url"]=origin+"/redirect"
    elif case=="timeout": rows[17]["selector"]="#never-appears"
    elif case=="disabled": rows[8]["value"]="WRONG"
    elif case!="pass": raise ValueError(case)
    return {"name":"Complex registration "+name+" "+case,"origin":origin,"steps":rows}
