import { Effect } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";

const headers = {
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "content-security-policy":
    "default-src 'none'; script-src 'self'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
};
const page = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Authorize Cairn CLI</title><main><h1>Authorize Cairn CLI</h1><p>Enter the code shown by <code>prd connect</code> to sign in on that computer. Type it yourself; authorizing gives that computer full access to your account.</p><form><label>Device code <input name="code" autocomplete="off" required></label><button name="decision" value="approve">Authorize this computer</button><button name="decision" value="deny">Deny</button></form><p role="status"></p><a href="/" target="_blank" rel="noopener">Sign in to Cairn</a></main><script defer src="/device/consent.js"></script></html>`;
const script = `const form=document.querySelector("form");
const status=document.querySelector('[role="status"]');
form.addEventListener("submit",async event=>{
  event.preventDefault();
  const decision=event.submitter?.value;
  if(decision!=="approve"&&decision!=="deny")return;
  const userCode=form.elements.namedItem("code").value.trim();
  if(!userCode)return;
  for(const button of form.querySelectorAll("button")) button.disabled=true;
  try{
    const verified=await fetch("/api/auth/device?user_code="+encodeURIComponent(userCode),{credentials:"same-origin",redirect:"error"});
    if(!verified.ok)throw Error("invalid code");
    const response=await fetch("/api/auth/device/"+decision,{method:"POST",credentials:"same-origin",redirect:"error",headers:{"content-type":"application/json"},body:JSON.stringify({userCode})});
    if(response.ok){status.textContent=decision==="approve"?"This computer is authorized. Return to the terminal.":"Authorization denied.";return;}
    status.textContent=response.status===401?"Sign in to Cairn, then submit your device code again.":"Check the code in the terminal and try again.";
  }catch{status.textContent="Cairn could not be reached. Try again.";}
  for(const button of form.querySelectorAll("button")) button.disabled=false;
});`;
/** The verification URI advertised by Better Auth. Only an explicit form action redeems a code. */
export const DeviceRoutes = HttpRouter.use((router) =>
  Effect.all(
    [
      router.add(
        "GET",
        "/device",
        HttpServerResponse.text(page, { contentType: "text/html; charset=utf-8", headers }),
      ),
      router.add(
        "GET",
        "/device/consent.js",
        HttpServerResponse.text(script, {
          contentType: "application/javascript; charset=utf-8",
          headers,
        }),
      ),
    ],
    { discard: true },
  ),
);
