/**
 * dsh-cnb Client half: the CNB panel.
 *
 * Everything here is presentation and polling; every CNB call, and the access
 * token itself, stay in the Host half behind `/dsh-cnb/api`. The browser never
 * receives the token.
 */
window.__ModuleLoader__.load({
  id: 'dsh-cnb',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useMemo, useRef, useState } = React

    const PANEL_ID = 'dsh-cnb'
    const NS = 'dsh-cnb'

    // The browser bundle is standalone. Keep this in sync with lib/cpu.js.
    const halfCoreHint = '0.5C 需要节点支持。CNB 文档列出的最低档为 1 核，实际分配和计费以 CNB 为准。'
    function cpuValue(input) {
      const text = String(input ?? '').trim()
      if (/^500m$/i.test(text)) return 0.5
      const match = /^(\d+(?:\.\d+)?|\.5)(?:\s*(?:c|核)(?:\s*[/·]?\s*\d+(?:\.\d+)?\s*gb?)?)?$/i.exec(text)
      const n = Number(match?.[1])
      return n === 0.5 || (Number.isInteger(n) && n >= 1 && n <= 64) ? n : null
    }

    const CPU_CHOICES_FALLBACK = [0.5, 1, 2, 4, 8, 16, 32, 64].map((cpus) => ({
      cpus,
      memoryGb: cpus * 2,
      label: `${cpus} 核 / ${cpus * 2}G`,
      note: cpus === 0.5 ? halfCoreHint : cpus === 64 ? '平台上限（amd64 最高 64 核）' : null,
    }))

    const CSS = `
.dcnb-page:has(.dcnb-assist) .dcnb-head{display:none}
.dcnb-page:has(.dcnb-assist) .dcnb-body{padding:0;gap:0}
.dcnb-assist{--accent:#183dcc;--line:color-mix(in srgb,currentColor 9%,transparent);--soft:color-mix(in srgb,currentColor 5.5%,transparent);--muted:var(--dsw-alias-label-secondary,#777);--paper:var(--dsw-alias-bg-base,#fafafa);--dcnb-panel-default:min(425px,43%);position:relative;display:flex;flex:1;min-height:400px;isolation:isolate;overflow:hidden;container-type:inline-size;font-size:15px;line-height:1.55;color:var(--dsw-alias-label-primary,#242426);background:var(--paper)}
.dcnb-assist *{box-sizing:border-box}
.dcnb-assist :is(.dcnb-dot-tick,.dcnb-dot-icon){border-radius:50%!important;clip-path:circle(50%)}
.dcnb-assist :is(.dcnb-dot-tab,.dcnb-dot-input,.dcnb-dot-bubble){border-radius:22px!important}
.dcnb-assist button,.dcnb-assist a,.dcnb-assist select{cursor:pointer}
.dcnb-assist button:disabled{cursor:default;opacity:.45}
.dcnb-assist button:focus-visible,.dcnb-assist a:focus-visible{outline:2px solid #5378f4;outline-offset:2px}
.dcnb-assist .dcnb-link{color:inherit;text-decoration:underline;text-underline-offset:3px}
.dcnb-assist :is(.dcnb-muted,.dcnb-btn){font-size:13px}
.dcnb-assist-main{display:flex;flex-direction:column;flex:1;min-width:0;position:relative}
.dcnb-dot-toolbar{display:flex;gap:4px;justify-content:flex-end;align-items:center;padding:10px 14px;position:absolute;inset:0 0 auto;z-index:2;pointer-events:none;background:linear-gradient(var(--paper),transparent)}
.dcnb-dot-toolbar>*{pointer-events:auto}
.dcnb-history-list{display:grid;gap:5px}
.dcnb-history-summary{margin:0 0 9px;padding:4px 9px 10px;color:var(--muted);font-size:13px}
.dcnb-history-row{display:flex;align-items:center;gap:11px;width:100%;min-width:0;border:1px solid var(--line);border-radius:13px;padding:11px;text-align:left;font:inherit;color:inherit;background:transparent}
.dcnb-history-row:hover,.dcnb-history-row[aria-current=true]{background:var(--soft)}
.dcnb-history-row[aria-current=true]{border-color:color-mix(in srgb,#5378f4 55%,var(--line))}
.dcnb-history-row>svg{width:18px;height:18px;color:var(--muted);flex:none}
.dcnb-history-row>span{min-width:0;flex:1}
.dcnb-history-row strong,.dcnb-history-row small{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dcnb-history-row strong{font-size:14px;font-weight:550;line-height:1.5}
.dcnb-history-row small{font-size:12px;color:var(--muted);margin-top:3px}
.dcnb-history-title{font-size:16px;font-weight:650;margin-left:9px}
.dcnb-history-empty{margin:26px 10px;text-align:center;color:var(--muted);font-size:14px}
.dcnb-assist-main:has(.dcnb-history-trigger)>.dcnb-dot-person{padding-top:50px}
.dcnb-memory-path{overflow-wrap:anywhere}
@container(max-width:480px){.dcnb-dot-toolbar{padding:6px;gap:1px}}
.dcnb-dot-icon,.dcnb-dot-pill,.dcnb-dot-line,.dcnb-dot-tab,.dcnb-dot-activity{appearance:none;border:0;font:inherit;color:inherit;background:transparent;padding:0}
.dcnb-dot-icon{width:34px;height:34px;display:inline-grid;place-items:center;border-radius:50%;flex:none}
.dcnb-dot-icon svg,.dcnb-dot-line svg{width:18px;height:18px;flex:none}
.dcnb-dot-icon:hover,.dcnb-dot-line:hover,.dcnb-dot-tab:hover,.dcnb-dot-activity:hover,.dcnb-dot-icon[aria-expanded=true]{background:var(--soft)}
.dcnb-assist .dcnb-dot-avatar{display:inline-block;position:relative;width:50px;height:50px;flex:none;background:radial-gradient(circle at 32% 24%,#599ffd 2%,transparent 55%),linear-gradient(130deg,#3c8aff,#165ccb 84%);border-radius:53% 45% 54% 38% / 54% 52% 45% 45%!important;box-shadow:inset 0 -7px 12px #084daf55,inset 2px 1px 3px #86b7ff9c,0 3px 5px #0048a31c;transform:rotate(-8deg);margin:11px auto 6px}
.dcnb-dot-avatar:before{content:'';position:absolute;width:80%;height:26%;left:6%;top:-3%;border-radius:60% 60% 32% 22% / 85% 90% 30% 35%;background:radial-gradient(ellipse at 35% 33%,#4c5260,transparent 48%),linear-gradient(#20242b,#080a0d);transform:rotate(-10deg);box-shadow:0 1px 2px #0006}
.dcnb-dot-avatar:after{content:'';position:absolute;width:4px;height:6px;border-radius:50%;left:36%;top:36%;box-shadow:13px 1px 1px #071125;background:#071125}
.dcnb-dot-avatar i{position:absolute;width:3px;height:5px;left:40%;top:-10%;background:#22252b;border-radius:100%}
/* The hat follows the head. Moving the eye and its shadow together keeps blinks in sync. */
@media(prefers-reduced-motion:no-preference){
 .dcnb-assist .dcnb-dot-avatar{transform-origin:50% 72%;animation:dcnb-don-idle 8s ease-in-out infinite}
 .dcnb-dot-avatar::after{animation:dcnb-don-eyes 8s ease-in-out infinite}
}
@keyframes dcnb-don-idle{
 0%,100%{transform:translateY(0) rotate(-8deg)}
 18%{transform:translateY(-4px) rotate(-5deg) scale(1.012)}
 34%{transform:translateY(0) rotate(-8deg)}
 44%{transform:translateY(-2px) rotate(-14deg)}
 53%{transform:translateY(-3px) rotate(-13deg)}
 66%{transform:translateY(0) rotate(-7deg)}
 83%{transform:translateY(-4px) rotate(-9deg) scale(1.012)}
}
@keyframes dcnb-don-eyes{
 0%,20%,22.5%,36%,61%,76%,78.5%,80%,82.5%,100%{transform:translate(0,0) scaleY(1)}
 21.2%,77.2%,81.2%{transform:translate(0,0) scaleY(.13)}
 41%,53%{transform:translate(2px,-1px) scaleY(1)}
}
.dcnb-orbit-item{padding:13px 0;border-bottom:1px solid var(--line)}
.dcnb-orbit-item small{display:block;margin:4px 0;color:var(--muted);white-space:pre-wrap;font-size:13px;line-height:1.6}
.dcnb-orbit .dcnb-row{flex-wrap:wrap;gap:5px}
.dcnb-orbit .dcnb-btn{padding:6px 9px;background:var(--soft)}
.dcnb-orbit .dcnb-muted{margin:10px 0;line-height:1.7}
.dcnb-orbit-field{display:block;margin:12px 0}
.dcnb-orbit-field .dcnb-input{display:block;width:100%;margin-top:5px;padding:9px 11px;font:inherit}
.dcnb-orbit-field textarea.dcnb-input{min-height:115px}
.dcnb-orbit .dcnb-assist-start{margin:7px 0}
.dcnb-orbit [role=status]{color:#138d72;padding:10px 0}
.dcnb-dot-person{display:flex;align-items:center;flex-direction:column;margin:0 auto;flex:none;width:100%;min-width:0;padding:30px 14px 0}
.dcnb-dot-person .dcnb-dot-pill,.dcnb-dot-person .dcnb-name-button{display:inline-flex;align-items:center;justify-content:center;max-width:min(100%,290px);min-height:34px;padding:3px 12px;border:0;box-shadow:none;background:transparent;color:inherit;font:inherit;font-weight:600;font-size:17px;line-height:1.4}
.dcnb-dot-person .dcnb-name-button{font-size:27px;font-weight:550;letter-spacing:-.6px}
.dcnb-dot-pill span,.dcnb-name-button span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dcnb-dot-person button:is(.dcnb-dot-pill,.dcnb-name-button):hover{color:var(--dsw-alias-label-secondary)}
.dcnb-name-edit{width:min(100%,300px);margin-top:4px}
.dcnb-name-edit>div{display:flex;align-items:center;gap:5px}
.dcnb-name-edit .dcnb-input{min-width:0;flex:1;text-align:center;font-size:17px;font-weight:550}
.dcnb-name-edit small{display:block;text-align:center;margin-top:5px;overflow-wrap:anywhere;color:var(--dsw-alias-state-error-primary,#ce4545)}
.dcnb-name-save,.dcnb-name-save:hover{background:var(--accent);color:white}
@media(prefers-reduced-motion:no-preference){
 .dcnb-dot-panel{animation:dcnb-panel-in .32s cubic-bezier(.2,.75,.2,1)}
 .dcnb-name-button,.dcnb-dot-pill{transition:color .18s,transform .18s}
 .dcnb-name-button:active,.dcnb-dot-pill:active{transform:scale(.96)}
}
@keyframes dcnb-panel-in{from{opacity:0;transform:translateX(32px)}to{opacity:1;transform:translateX(0)}}
.dcnb-assist-scroll{flex:1;overflow:auto;overscroll-behavior:contain;min-height:0;padding:20px clamp(14px,3%,36px) 28px}
.dcnb-dot-conversation{max-width:920px;margin:0 auto;display:flex;flex-direction:column;gap:6px;min-width:0}
.dcnb-dot-welcome{font-size:13px;text-align:center;max-width:625px;align-self:center;color:var(--muted);margin:10px 15px 4px}
.dcnb-dot-bubble{background:var(--soft);max-width:88%;width:fit-content;border-radius:21px;padding:8px 16px;line-height:1.6;overflow-wrap:anywhere;white-space:pre-wrap}
.dcnb-dot-bubble.dcnb-dot-answer{white-space:normal}
.dcnb-dot-bubble.dcnb-dot-question{align-self:flex-end;color:white;background:var(--accent);margin:10px 0}
.dcnb-dot-answer .dcnb-md-p{font:inherit;margin:0 0 9px;white-space:pre-wrap}
.dcnb-dot-answer>:last-child{margin-bottom:0}
.dcnb-dot-answer pre{white-space:pre-wrap;overflow-wrap:anywhere}
.dcnb-dot-line>span:first-of-type{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dcnb-dot-typing{display:flex;gap:5px;align-items:center;padding:0 15px;height:39px}
.dcnb-dot-typing i{width:7px;height:7px;border-radius:50%;background:currentColor;opacity:.38}
.dcnb-dot-typing i:nth-child(2){animation-delay:140ms}
.dcnb-dot-typing i:nth-child(3){animation-delay:280ms}
.dcnb-don-drop{position:absolute;inset:10px;z-index:6;display:grid;place-content:center;justify-items:center;gap:8px;pointer-events:none;border-radius:22px;border:2px dashed #548cff;color:inherit;background:color-mix(in srgb,var(--paper) 90%,transparent);backdrop-filter:blur(10px)}
.dcnb-don-drop svg{width:34px;color:#528aff}
.dcnb-don-tray{display:flex;gap:7px;flex-wrap:wrap;max-height:136px;overflow:auto;padding:5px 2px}
.dcnb-don-chip{min-width:0;max-width:100%;display:flex;align-items:center;gap:8px;font:inherit;font-size:13px;border:0;color:inherit;background:var(--soft);padding:6px 10px;border-radius:15px}
.dcnb-don-chip span{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.dcnb-don-chip img{width:44px;height:44px;object-fit:cover;border-radius:10px}
.dcnb-don-chip svg{width:17px;height:17px;flex:none}
.dcnb-dot-question .dcnb-don-chip{margin:4px 0;background:#ffffff1a;text-align:left}
.dcnb-dot-question .dcnb-don-chip:has(img){display:block;width:fit-content;padding:0;overflow:hidden}
.dcnb-dot-question .dcnb-don-chip img{display:block;width:auto;height:auto;max-width:min(100%,245px);max-height:184px}
.dcnb-dot-question .dcnb-don-chip:has(img) span{display:none}
.dcnb-cloud-window,.dcnb-cloud-link,.dcnb-don-viewer{background:var(--paper);border:1px solid var(--line);border-radius:18px;overflow:hidden;color:inherit;font:inherit;padding:0;box-sizing:border-box}
.dcnb-cloud-window{width:min(100%,436px);align-self:flex-start;box-shadow:0 4px 16px #00000009}
.dcnb-cloud-window[data-live=true]{border-color:color-mix(in srgb,#5589fe 55%,var(--line));box-shadow:0 0 0 2px #548aff12,0 6px 22px #2349a20e}
.dcnb-cloud-bar,.dcnb-view-head,.dcnb-view-foot,.dcnb-cloud-link,.dcnb-cloud-open{display:flex;align-items:center;gap:9px;padding:9px 14px;font-size:13px;line-height:1.5}
.dcnb-cloud-bar,.dcnb-view-foot{color:var(--muted);background:var(--soft)}
.dcnb-cloud-bar>span,.dcnb-view-head strong{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dcnb-cloud-bar small{font-size:12px;display:inline-flex;align-items:center;gap:7px}
.dcnb-cloud-bar small:before{content:'';width:6px;height:6px;background:#26b67c;border-radius:50%;box-shadow:0 0 0 3px #26b67c1c}
.dcnb-cloud-screen{aspect-ratio:8/5;display:grid;place-items:center;background:linear-gradient(150deg,#7299fb0e,transparent),var(--paper)}
.dcnb-cloud-screen img{width:100%;height:100%;object-fit:contain;display:block;min-height:0}
.dcnb-cloud-screen>div{display:grid;justify-items:center;color:var(--muted);font-size:13px;gap:12px;padding:18px;text-align:center;overflow-wrap:anywhere}
.dcnb-cloud-screen>div svg{width:32px;height:32px;color:#6792ed;stroke-width:1.3}
.dcnb-cloud-open,.dcnb-cloud-screen button{font:inherit;color:inherit;background:transparent;border:none;cursor:pointer}
.dcnb-cloud-open{border-top:1px solid var(--line);justify-content:center;width:100%;font-size:14px;font-weight:500;padding:11px}
.dcnb-cloud-screen button,.dcnb-cloud-link{cursor:pointer;background:var(--soft);border:1px solid var(--line);border-radius:22px;padding:8px 14px}
.dcnb-cloud-link{width:fit-content;font-size:14px}
.dcnb-cloud-open:hover,.dcnb-cloud-link:hover,.dcnb-cloud-screen button:hover{background:#5184fd1a}
.dcnb-don-viewer{width:min(1080px,94vw,119vh);margin:auto;max-height:94dvh;overflow:auto;box-shadow:0 24px 96px #0003}
.dcnb-don-viewer::backdrop{background:#090f1c80;backdrop-filter:blur(6px)}
.dcnb-view-head{font-size:15px;padding:6px 9px 6px 16px}
.dcnb-view-foot{justify-content:space-between;flex-wrap:wrap}
.dcnb-view-foot button{cursor:pointer;background:none;border:0;padding:0;font:inherit;color:inherit;font-weight:600;text-decoration:underline;text-underline-offset:3px}
.dcnb-assist .dcnb-don-output{border:1px solid var(--line);background:var(--soft);width:fit-content;max-width:min(100%,540px);border-radius:16px;overflow:hidden;padding:0;cursor:zoom-in;color:inherit;display:block}
.dcnb-don-output img{display:block;max-width:100%;max-height:400px;object-fit:contain}
.dcnb-don-output span{display:block;font-size:13px;padding:12px 16px;overflow-wrap:anywhere}
.dcnb-don-viewer .dcnb-don-photo{margin:0 auto;max-height:calc(94dvh - 105px);border-radius:0;object-fit:contain}
@media(prefers-reduced-motion:no-preference){.dcnb-don-viewer[open],.dcnb-cloud-window,.dcnb-don-output img{animation:dcnb-don-in .32s cubic-bezier(.22,.68,.24,1) both}}
.dcnb-cloud-tabs{display:flex;align-items:center;gap:8px;padding:10px 12px;overflow:auto}
.dcnb-cloud-tabs button,.dcnb-cloud-bar button{white-space:nowrap;flex-shrink:0}
.dcnb-cloud-tabs button[aria-pressed=true]{color:var(--brand);background:#548aff1a}
.dcnb-cloud-alert{font-size:13px;line-height:1.6;padding:12px 14px;color:var(--muted)}
.dcnb-cloud-alert{color:var(--dsw-alias-danger,#c24545)}
.dcnb-cloud-window form.dcnb-cloud-bar{gap:4px;flex-wrap:wrap;padding:7px}
.dcnb-cloud-window .dcnb-cloud-bar input{flex:1;min-width:76px;color:inherit;background:var(--paper)}
.dcnb-cloud-window .dcnb-cloud-screen img{user-select:none;aspect-ratio:8/5;cursor:default}
.dcnb-cloud-window[data-manual=true] .dcnb-cloud-screen img{cursor:crosshair}
.dcnb-cloud-window .dcnb-cloud-screen img:focus{outline:2px solid #548aff;outline-offset:-2px}
.dcnb-dot-conversation .dcnb-cloud-screen img{cursor:zoom-in}
.dcnb-don-photo{display:block;max-width:100%;margin:12px auto;border-radius:12px}
@keyframes dcnb-don-in{0%{opacity:0;transform:translate3d(0,16px,0) scale(.94)}65%{opacity:1;transform:translate3d(0,-1px,0) scale(1.006)}100%{opacity:1;transform:translate3d(0,0,0) scale(1)}}
@keyframes dcnb-don-pulse{0%,62%,100%{opacity:.2;transform:translateY(0) scale(.92)}30%{opacity:.68;transform:translateY(-3px) scale(1.06)}}
@media(prefers-reduced-motion:no-preference){
 .dcnb-assist .dcnb-dot-typing i{animation-name:dcnb-don-pulse;animation-duration:1.14s;animation-iteration-count:infinite;animation-timing-function:ease-in-out}
 .dcnb-dot-bubble[data-new=true],.dcnb-don-tray .dcnb-don-chip,.dcnb-don-drop{animation:dcnb-don-in .47s cubic-bezier(.22,.68,.24,1) both;transform-origin:bottom left}
 .dcnb-dot-bubble.dcnb-dot-question{transform-origin:bottom right}
 .dcnb-dot-typing[data-new=true]{animation-delay:120ms}
 .dcnb-dot-input,.dcnb-dot-icon,.dcnb-don-chip{transition:transform .24s ease-out,background-color .24s,border-color .24s,opacity .24s}
 .dcnb-dot-icon:not(:disabled):active,.dcnb-don-chip:active{transform:scale(.92)}
}
.dcnb-dot-compose{flex:none;z-index:1;width:min(920px,94%);margin:0 auto;padding:0 0 12px}
.dcnb-dot-input{border-radius:25px;border:1px solid var(--line);padding:7px;display:flex;gap:5px;align-items:flex-end;background:var(--paper);box-shadow:0 2px 7px #0000000b,0 -12px 48px #00000006}
.dcnb-dot-input:focus-within{border-color:#6d8bec80}
.dcnb-dot-input textarea{flex:1;min-width:0;max-height:160px;min-height:34px;padding:5px 0;resize:none;field-sizing:content;border:0;outline:0;color:inherit;background:transparent;font:inherit;line-height:24px}
.dcnb-dot-input .dcnb-dot-send{background:var(--accent);color:white;width:31px;height:31px;margin:1px}
.dcnb-dot-input .dcnb-dot-send:hover{background:#214ddd}
.dcnb-dot-compose-note{display:flex;align-items:center;justify-content:center;gap:10px;min-height:26px;margin:4px 0;color:var(--muted);font-size:12px}
.dcnb-dot-compose-note button{font:inherit;color:inherit;border:0;background:transparent;max-width:90%;text-overflow:ellipsis;overflow:hidden;white-space:nowrap}
.dcnb-dot-compose-note button:hover{text-decoration:underline}
.dcnb-dot-panel{position:relative;display:flex;flex-direction:column;flex:0 0 var(--dcnb-panel-width,var(--dcnb-panel-default));width:var(--dcnb-panel-width,var(--dcnb-panel-default));min-width:0;max-width:calc(100% - 180px);background:var(--paper);border-left:1px solid var(--line);z-index:4;overflow:hidden}
.dcnb-dot-panel *{box-sizing:border-box}
.dcnb-dot-resizer{flex:none;width:8px;margin:0 -4px;cursor:col-resize;position:relative;z-index:5;touch-action:none;user-select:none;outline:none}
.dcnb-dot-resizer:before{content:"";position:absolute;top:0;bottom:0;left:3px;width:2px;border-radius:2px;background:transparent;transition:background-color .15s}
.dcnb-dot-resizer:hover:before,.dcnb-dot-resizer:focus-visible:before,.dcnb-assist[data-resizing] .dcnb-dot-resizer:before{background:var(--line)}
.dcnb-assist[data-resizing]{cursor:col-resize}
.dcnb-assist[data-resizing] *{user-select:none!important}
.dcnb-dot-panel .dcnb-dot-person{margin-bottom:14px;padding-top:0}
.dcnb-assist .dcnb-dot-panel .dcnb-dot-avatar{width:52px;height:52px}
.dcnb-dot-panel-header{display:flex;align-items:center;gap:4px;padding:10px 13px 2px;flex:none}
.dcnb-dot-tabs{display:flex;justify-content:center;gap:3px;margin-bottom:18px}
.dcnb-dot-tab{font-size:16px;color:var(--muted);border-radius:32px;padding:7px 14px}
.dcnb-dot-tab[aria-selected=true]{background:var(--soft);color:inherit;font-weight:520}
.dcnb-dot-content{overflow:auto;flex:1;min-height:0;overscroll-behavior:contain;padding:0 15px 26px}
.dcnb-dot-line,.dcnb-dot-activity{width:100%;text-align:left;display:flex;align-items:center;gap:11px;border-radius:10px;padding:9px 10px;min-height:39px;text-decoration:none;color:inherit}
.dcnb-dot-line small{margin-left:auto;color:var(--muted);font-size:13px;max-width:54%;text-overflow:ellipsis;white-space:nowrap;overflow:hidden}
.dcnb-workspace-status{display:flex;align-items:center;gap:11px;padding:9px 10px;min-height:39px;overflow-wrap:anywhere}
.dcnb-workspace-status::before{content:"";flex:none;width:8px;height:8px;margin:0 5px;border-radius:50%;background:var(--muted)}
.dcnb-workspace-status[data-phase=ready]::before{background:#23ad72}
.dcnb-workspace-status[data-phase=warning]::before{background:#dd9125}
.dcnb-workspace-status[data-phase=loading]::before{box-sizing:border-box;width:16px;height:16px;margin:0 1px;border:2px solid var(--line);border-top-color:#528aff;border-right-color:#528aff;background:none}
.dcnb-workspace-status small{display:block;color:var(--muted);font-size:13px}
@media(prefers-reduced-motion:no-preference){.dcnb-workspace-status[data-phase=loading]::before{animation:dcnb-workspace-spin .9s linear infinite}}
@keyframes dcnb-workspace-spin{to{transform:rotate(360deg)}}
.dcnb-dot-section{font-size:15px;font-weight:500;margin:18px 10px 9px;color:var(--muted)}
.dcnb-dot-section:first-child{margin-top:6px}
.dcnb-dot-activity{align-items:flex-start;padding:10px}
.dcnb-dot-activity strong,.dcnb-dot-activity small{display:-webkit-box;-webkit-box-orient:vertical;overflow:hidden;-webkit-line-clamp:2;overflow-wrap:anywhere}
.dcnb-dot-activity strong{font-weight:600;line-height:1.5}
.dcnb-dot-activity small{color:var(--muted);font-size:14px;margin-top:2px}
.dcnb-dot-tick{flex:none;display:inline-grid;place-items:center;color:var(--paper);background:#aaa;width:16px;height:16px;font-weight:600;font-size:11px;border-radius:50%;margin-top:4px}
.dcnb-dot-tick[data-state=running]{background:#3866dc;color:white}
.dcnb-dot-tick[data-state=failed]{background:#c7403c;color:white}
.dcnb-dot-detail{padding:13px 6px;overflow-wrap:anywhere}
.dcnb-dot-detail h3{font-weight:600;font-size:16px;margin:5px 0 9px}
.dcnb-dot-detail>p{color:var(--muted);margin:0 0 16px;white-space:pre-wrap}
.dcnb-dot-timeline{border-top:1px solid var(--line);margin:28px 0 12px;padding:24px 0 0}
.dcnb-dot-step{display:flex;position:relative;gap:13px;padding:9px 0;align-items:flex-start}
.dcnb-dot-step:not(:last-child):after{content:'';position:absolute;left:7px;top:34px;bottom:-8px;width:2px;background:var(--line)}
.dcnb-dot-step .dcnb-dot-tick[data-state=succeeded]{background:var(--dsw-alias-label-primary,#282828)}
.dcnb-dot-step small{display:block;font-size:13px;color:var(--muted);white-space:pre-wrap}
.dcnb-dot-detail textarea{width:100%;min-height:220px;resize:vertical;font:inherit;border-radius:12px;border:1px solid var(--line);color:inherit;background:transparent;padding:12px}
.dcnb-dot-detail pre{white-space:pre-wrap;font-size:13px;word-break:break-word}
.dcnb-dot-detail .dcnb-select,.dcnb-dot-content .dcnb-select{max-width:100%;width:100%;min-width:0;padding:9px;margin:5px 0 12px;font-size:14px}
.dcnb-assist-start{background:var(--accent);color:white;border-radius:18px;padding:8px 14px;text-decoration:none;border:0;font:inherit;font-size:14px}
.dcnb-assist-center,.dcnb-assist-fields{display:flex;flex-direction:column;gap:10px;margin:10px 0}
.dcnb-assist-center h2{font-size:17px;margin:0}
.dcnb-assist-fields{gap:0}
.dcnb-dot-route{display:flex;gap:8px;align-items:flex-start;margin-bottom:8px;padding:13px;border:1px solid var(--line);border-radius:14px;cursor:pointer}
.dcnb-dot-route:has(input:checked){background:color-mix(in srgb,#355de4 6%,transparent);border-color:#365fe090}
.dcnb-dot-route input{margin:5px 3px;accent-color:var(--accent)}
.dcnb-dot-route small{display:block;color:var(--muted);font-size:13px}
@container(max-width:760px){
 .dcnb-dot-person{padding-top:38px}
 .dcnb-assist-main>.dcnb-dot-person .dcnb-dot-avatar{width:48px;height:48px}
 .dcnb-dot-tab{font-size:15px;padding:7px 11px}
 .dcnb-dot-bubble{font-size:14px;max-width:94%}
 .dcnb-dot-content{padding-inline:11px}
 .dcnb-dot-welcome{font-size:12px}
}

.dcnb-dot-file-row{display:flex;align-items:center}.dcnb-dot-file-row .dcnb-dot-line{min-width:0;flex:1}
.dcnb-dot-feature{display:flex;align-items:center;gap:12px;padding:10px 0;border-bottom:1px solid var(--line)}
.dcnb-dot-feature>div{flex:1;min-width:0}.dcnb-dot-feature small{display:block;color:var(--muted);overflow-wrap:anywhere}.dcnb-dot-feature input{accent-color:var(--accent);width:17px;height:17px}
/* Detail drawers adapted from Octop 1.0.3 OctopCard and FileEditModal (LICENSE-octop). */
.dcnb-dot-panel[data-octop]{--brand:#4973ed;--stroke:color-mix(in srgb,currentColor 12%,transparent);--wash:color-mix(in srgb,currentColor 3%,transparent);--dcnb-panel-default:min(880px,50%);position:relative;inset:auto;box-shadow:none;container-type:inline-size;font-size:14px;line-height:1.55}
.dcnb-dot-panel[data-octop] .dcnb-dot-panel-header{padding:10px 16px;border-bottom:1px solid var(--line);gap:10px}
.dcnb-dot-panel[data-octop] .dcnb-dot-content{padding:0 24px 24px}
.dcnb-dot-panel[data-octop] .dcnb-dot-detail{padding:22px 0}
.dcnb-dot-panel[data-octop] h3,.dcnb-dot-panel[data-octop] h2{font-size:22px;line-height:1.4;letter-spacing:-.02em;margin:0;font-weight:650}
.dcnb-dot-panel[data-octop] .dcnb-dot-section{font-weight:600;color:inherit;font-size:16px;margin:24px 0 12px}
.dcnb-dot-panel[data-octop] .dcnb-row{gap:8px}
.dcnb-dot-panel[data-octop] .dcnb-orbit>.dcnb-row:first-child{margin-bottom:20px}
.dcnb-dot-panel[data-octop] .dcnb-dot-line{padding:12px 14px;border:1px solid var(--stroke);margin-bottom:8px}
.dcnb-dot-panel[data-octop] .dcnb-btn,.dcnb-dot-panel[data-octop] .dcnb-assist-start{font-size:14px;line-height:20px;border-radius:8px;padding:7px 14px;display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:34px}
.dcnb-dot-panel[data-octop] .dcnb-btn{color:inherit;background:var(--wash);box-shadow:inset 0 0 0 1px var(--stroke)}
.dcnb-dot-panel[data-octop] .dcnb-btn:hover{background:var(--soft);color:var(--brand)}
.dcnb-dot-panel[data-octop] .dcnb-assist-start{background:var(--brand);font-weight:500}
.dcnb-dot-panel[data-octop] .dcnb-assist-start:hover{filter:brightness(1.08)}
.dcnb-dot-panel[data-octop] :is(.dcnb-input,.dcnb-select){border:1px solid var(--stroke);border-radius:9px;font-size:14px;padding:9px 12px;min-width:0}
.dcnb-dot-panel[data-octop] .dcnb-assist-fields{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,196px),1fr));gap:14px}
.dcnb-dot-panel[data-octop] .dcnb-assist-fields>label{min-width:0}
.dcnb-dot-panel[data-octop] .dcnb-assist-center{gap:15px;margin-block:20px}
.dcnb-dot-panel[data-octop] details,.dcnb-ot-box{border:1px solid var(--stroke);border-radius:14px;padding:18px;background:var(--paper);margin:12px 0 20px;overflow-wrap:anywhere}
.dcnb-dot-panel[data-octop] summary{font-weight:550;cursor:pointer}
.dcnb-dot-panel[data-octop] .dcnb-orbit-item{border:1px solid var(--stroke);padding:16px;border-radius:12px;margin-bottom:12px}
.dcnb-dot-panel[data-octop] .dcnb-orbit-item>.dcnb-row{margin-top:12px}
.dcnb-ot-breadcrumb{color:var(--muted);display:flex;align-items:center;gap:8px;font-size:13px;min-width:0}
.dcnb-ot-breadcrumb strong{color:var(--dsw-alias-label-primary);font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dcnb-ot-tabs{display:flex;align-items:center;gap:22px;border-bottom:1px solid var(--line);margin:14px 0 18px;overflow:auto}
.dcnb-ot-tabs button{padding:8px 1px 11px;border:0;border-bottom:2px solid transparent;color:var(--muted);font:inherit;white-space:nowrap;background:none}
.dcnb-ot-tabs button[aria-pressed=true]{color:var(--brand);border-color:currentColor;font-weight:600}
.dcnb-ot-toolbar{display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin:16px 0}
.dcnb-ot-toolbar .dcnb-input{flex:1;max-width:370px}
.dcnb-ot-toolbar>small{color:var(--muted);margin-right:auto;font-size:13px}
.dcnb-ot-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(340px,100%),1fr));gap:16px;padding:4px 0 22px;min-width:0}
.dcnb-ot-grid[data-list=true]{grid-template-columns:1fr;gap:9px}
.dcnb-ot-card{background:var(--paper);border:1px solid var(--stroke);border-radius:14px;display:flex;flex-direction:column;overflow:hidden;min-width:0;min-height:140px;transition:transform .2s,border-color .2s}
.dcnb-ot-card:hover{transform:translateY(-1px);border-color:color-mix(in srgb,var(--brand) 48%,var(--stroke))}
.dcnb-ot-card>header{display:flex;align-items:center;gap:12px;padding:16px 16px 0;min-width:0}
.dcnb-ot-card>header>div{flex:1;min-width:0}
.dcnb-ot-card>header strong{display:block;font-size:15px;font-weight:600;line-height:24px;overflow-wrap:anywhere}
.dcnb-ot-card>header small{display:block;font-size:12px;color:var(--muted);overflow-wrap:anywhere}
.dcnb-ot-logo{width:44px;height:44px;flex:none;border-radius:10px;display:grid;place-items:center;background:color-mix(in srgb,var(--brand) 10%,transparent);color:var(--brand)}
img.dcnb-ot-logo{background:transparent;object-fit:contain}
.dcnb-ot-logo svg{width:22px;height:22px}
.dcnb-ot-card>p{font-size:13px;color:var(--muted);line-height:22px;margin:10px 16px 15px;overflow-wrap:anywhere;white-space:pre-wrap}
.dcnb-ot-card>footer,.dcnb-ot-footer{display:flex;align-items:center;gap:8px;min-height:46px;padding:10px 16px;flex-wrap:wrap;justify-content:flex-end;margin-top:auto;min-width:0;border-top:1px solid var(--line)}
.dcnb-ot-card>footer>small{margin-right:auto;color:var(--muted);font-size:13px}
.dcnb-ot-card>footer>small[data-enabled=true]{color:#17a076}
.dcnb-ot-card .dcnb-ot-switch{appearance:none;position:relative;cursor:pointer;background:#90989e78;width:36px;height:21px;border-radius:18px!important;border:0;margin:0}
.dcnb-ot-switch:checked{background:var(--brand)}
.dcnb-ot-switch:before{content:'';position:absolute;inset:3px auto auto 3px;width:15px;height:15px;border-radius:50%;background:white;box-shadow:0 1px 3px #0002;transition:transform .18s}
.dcnb-ot-switch:checked:before{transform:translateX(15px)}
.dcnb-ot-empty{display:grid;justify-items:center;gap:8px;border:1px dashed var(--stroke);border-radius:12px;padding:36px 18px;color:var(--muted);margin:16px 0;text-align:center}
.dcnb-ot-empty svg{width:30px;height:30px;opacity:.65}
.dcnb-ot-figures{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(155px,100%),1fr));gap:12px}
.dcnb-ot-figures>div{border:1px solid var(--stroke);border-radius:12px;padding:15px;background:var(--wash);font-size:13px;color:var(--muted)}
.dcnb-ot-figures strong{display:block;color:var(--dsw-alias-label-primary);font-weight:600;font-variant-numeric:tabular-nums;font-size:21px;margin-top:6px}
.dcnb-ot-meter{height:9px;background:var(--soft);border-radius:6px;margin:9px 0 22px;overflow:hidden}
.dcnb-ot-meter i{height:100%;display:block;background:var(--brand);border-radius:inherit}
.dcnb-ot-guide{display:flex;flex-direction:column;flex:1;min-height:360px}
.dcnb-dot-panel[data-octop=guide] .dcnb-dot-detail{display:flex;flex-direction:column;min-height:100%;padding-bottom:0}
.dcnb-dot-panel[data-octop=guide] .dcnb-dot-detail textarea,.dcnb-ot-preview{flex:1;min-height:240px;width:100%;margin:0;padding:16px 18px;resize:none;outline:none;background:var(--wash);color:inherit;border:1px solid var(--stroke);border-radius:10px;font:14px/1.7 ui-monospace,"SF Mono",Menlo,Consolas,monospace;tab-size:2;overflow:auto}
.dcnb-dot-panel[data-octop=guide] .dcnb-dot-detail textarea:focus-visible{box-shadow:inset 0 0 0 2px var(--brand)}
.dcnb-ot-preview{font:inherit}
.dcnb-memory p{color:var(--muted);font-size:13px;line-height:1.7;margin:12px 0}
.dcnb-memory p[role=alert]{color:var(--dsw-alias-danger,#c24545)}
.dcnb-memory textarea{background:var(--wash);font:inherit;line-height:1.7;min-height:clamp(230px,38vh,540px)}
.dcnb-memory .dcnb-ot-footer{flex-wrap:wrap}
.dcnb-ot-footer{padding:12px 0 0;margin-top:16px}
.dcnb-ot-footer small{color:var(--muted);margin-right:auto}
@container(max-width:600px){
 .dcnb-dot-panel[data-octop] .dcnb-dot-content{padding:0 14px 16px}
 .dcnb-dot-panel[data-octop] h3{font-size:19px}
 .dcnb-ot-grid{gap:12px}
 .dcnb-ot-tabs{gap:16px}
 .dcnb-ot-figures{grid-template-columns:repeat(2,minmax(0,1fr))}
 .dcnb-ot-figures strong{font-size:18px}
}
/* Both Octop surfaces occupy the entire drawer, including in native fullscreen. */
.dcnb-dot-panel[data-remote=true]{--dcnb-panel-default:min(68%,1240px);border:0;box-shadow:none}
.dcnb-dot-panel[data-remote=true]:fullscreen{width:100vw!important;max-width:none;height:100dvh;background:var(--paper)}
.dcnb-dot-panel[data-remote=true]>.dcnb-dot-content{display:flex;flex-direction:column;padding:0;overflow:hidden;min-height:0}
.dcnb-dot-panel[data-remote=true] .dcnb-cloud-window,.dcnb-remote-desktop{width:100%;flex:1;min-height:0;display:flex;flex-direction:column;margin:0;border:0;box-shadow:none;border-radius:0;background:var(--paper);animation:none}
.dcnb-remote-head{display:flex;gap:4px;align-items:center;flex:none;min-height:48px;padding:6px 10px;background:var(--paper);color:inherit}
.dcnb-remote-title{display:flex;align-items:baseline;gap:10px;min-width:0;flex:1;white-space:nowrap;overflow:hidden}
.dcnb-remote-title strong{font-size:14px;font-weight:600}
.dcnb-remote-title small{font-size:12px;color:var(--muted);overflow:hidden;text-overflow:ellipsis}
.dcnb-remote-switch{display:flex;align-items:center;flex:none;border-radius:100px;padding:3px;background:var(--soft);margin-right:5px}
.dcnb-remote-switch button{appearance:none;display:flex;align-items:center;justify-content:center;gap:6px;background:none;color:var(--muted);font:inherit;font-size:13px;line-height:1.5;font-weight:500;padding:5px 13px;border-radius:50px;border:0;cursor:pointer;white-space:nowrap}
.dcnb-remote-switch button[aria-pressed=true]{color:inherit;background:var(--paper);box-shadow:0 1px 4px #0001}
.dcnb-remote-switch button[aria-pressed=true]:before{content:"";display:block;width:6px;height:6px;flex:none;border-radius:50%;background:#3d82fd}
.dcnb-remote-switch button:disabled{opacity:.55;cursor:wait}
.dcnb-remote-switch button:hover:not(:disabled){color:inherit}
.dcnb-remote-message{padding:5px 14px;color:var(--muted);font-size:13px;text-align:center}
.dcnb-dot-panel[data-remote=true] .dcnb-cloud-screen,.dcnb-remote-canvas{display:grid;position:relative;place-items:center;aspect-ratio:auto;flex:1;min-height:0;min-width:0;overflow:hidden;background:var(--paper)}
.dcnb-dot-panel[data-remote=true] .dcnb-cloud-screen img,.dcnb-remote-canvas img{position:absolute;inset:0;display:block;object-fit:contain;aspect-ratio:auto;width:100%;height:100%;max-height:none;user-select:none;margin:0;border:0;border-radius:0}
.dcnb-remote-canvas img[tabindex="0"]{cursor:crosshair}
.dcnb-remote-desktop .dcnb-cloud-bar{flex-wrap:wrap}
.dcnb-remote-desktop .dcnb-remote-head{flex-wrap:wrap}
.dcnb-dot-panel[data-remote=true] img:focus{outline:none}
.dcnb-dot-panel[data-remote=true] img:focus-visible{outline:2px solid var(--brand);outline-offset:-2px}
.dcnb-dot-panel[data-remote=true] .dcnb-cloud-bar{flex:none;background:var(--paper);padding:5px 10px;gap:3px}
.dcnb-dot-panel[data-remote=true] .dcnb-cloud-bar .dcnb-input{background:var(--soft);color:inherit;border:0;border-radius:16px;min-width:50px;flex:1;padding:7px 13px}
.dcnb-dot-panel[data-remote=true] .dcnb-cloud-bar .dcnb-btn{border:0;box-shadow:none;background:none;padding:6px 8px;color:inherit}
.dcnb-dot-panel[data-remote=true] .dcnb-cloud-bar .dcnb-btn:hover{background:var(--soft)}
.dcnb-dot-panel[data-remote=true] .dcnb-cloud-tabs{padding:2px 10px 6px;flex:none}
.dcnb-remote-options{overflow:auto;min-height:0;padding:0 20px 20px}
@container(max-width:540px){
 .dcnb-remote-title strong,.dcnb-remote-title small{display:none}
 .dcnb-remote-head{padding:4px;gap:1px}
 .dcnb-remote-switch{margin-right:0}
 .dcnb-remote-switch button{font-size:12px;padding:5px 8px}
 .dcnb-remote-head .dcnb-dot-icon{width:29px;height:32px}
 .dcnb-remote-head{flex-wrap:wrap}
 .dcnb-dot-panel[data-remote=true] .dcnb-cloud-bar .dcnb-btn{padding:5px}
}
@container(max-width:720px){
 .dcnb-dot-panel[data-remote=true]{position:absolute;inset:0;max-width:none;width:100%;height:100%;z-index:6}
}
.dcnb-remote-head .dcnb-dot-icon{cursor:pointer}
.dcnb-remote-canvas img{cursor:default}
.dcnb-remote-canvas img[tabindex="0"]{touch-action:manipulation}
.dcnb-page{box-sizing:border-box;display:flex;flex-direction:column;height:100%;min-height:0;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-size:13px}
.dcnb-head{display:flex;align-items:center;gap:10px;padding:16px 20px 12px}
.dcnb-head h1{margin:0;font-size:16px;font-weight:600;letter-spacing:.2px}
.dcnb-head p{margin:2px 0 0;font-size:12px;color:var(--dsw-alias-label-secondary)}
/* 副标题：当前页签用主色强调，后面接一句定位描述。 */
.dcnb-tagline{max-width:min(920px,72vw)}
.dcnb-spacer{flex:1}
.dcnb-tabs{display:flex;gap:4px;padding:0 16px;border-bottom:1px solid var(--dsw-alias-border-l1);flex-wrap:wrap}
.dcnb-tab{appearance:none;border:0;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;padding:8px 10px;border-radius:8px 8px 0 0;cursor:pointer;border-bottom:2px solid transparent}
.dcnb-tab[data-active=true]{color:var(--dsw-alias-label-primary);border-bottom-color:var(--dsw-alias-label-primary)}
.dcnb-body{flex:1;min-height:0;overflow:auto;padding:16px 20px 32px;display:flex;flex-direction:column;gap:14px}
.dcnb-vpn{width:100%;max-width:940px;margin:0 auto;display:grid;gap:14px;line-height:1.55;min-width:0;--vpn-accent:#3476e4;grid-template-columns:minmax(0,1fr)}
.dcnb-vpn .dcnb-card,.dcnb-vpn-top{padding:18px 20px;min-width:0;overflow-wrap:anywhere}
.dcnb-vpn strong{font-size:15px;font-weight:600}
.dcnb-vpn-top{border-radius:16px;border:1px solid var(--dsw-alias-border-l1);background:radial-gradient(ellipse at 8% 70%,color-mix(in srgb,var(--vpn-accent) 10%,transparent),transparent 65%),var(--dsw-alias-bg-layer-1)}
.dcnb-vpn-top[data-on=true]{--vpn-accent:#098965}
.dcnb-flag{flex:none;border-radius:3px;box-shadow:0 0 0 1px #8883;object-fit:cover}
.dcnb-country-trigger,.dcnb-country-option{display:flex;align-items:center;justify-content:flex-start;gap:10px;font:inherit;color:inherit;background:transparent;border:0;border-radius:10px;cursor:pointer;text-align:left;line-height:1.4;padding:10px 12px}
.dcnb-country-trigger{padding:8px 12px;max-width:100%;border:1px solid var(--dsw-alias-border-l1)}
.dcnb-country-trigger:hover,.dcnb-country-option:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dcnb-country-option{width:100%;min-height:42px}
.dcnb-country-option[aria-pressed=true]{background:color-mix(in srgb,#3981ff 13%,transparent);font-weight:600}
.dcnb-country-dialog{position:fixed;inset:0;margin:auto;box-sizing:border-box;width:min(410px,94vw);max-height:88dvh;border-radius:20px;border:1px solid var(--dsw-alias-border-l1);padding:18px;background:var(--dsw-alias-bg-layer-1,Canvas);color:var(--dsw-alias-label-primary,CanvasText);box-shadow:0 18px 64px #0003}
.dcnb-country-dialog[open]{display:flex;flex-direction:column;gap:10px}
.dcnb-country-dialog::backdrop{background:#10192850;backdrop-filter:blur(3px)}
.dcnb-country-dialog .dcnb-input{width:100%;box-sizing:border-box;flex:none}
.dcnb-country-list{height:min(46dvh,410px);overflow:auto;overscroll-behavior:contain;min-height:64px}
.dcnb-country-caption{padding:10px 12px;font-size:12px;color:var(--dsw-alias-label-secondary)}
.dcnb-vpn-exit{padding-top:12px;margin-top:12px;border-top:1px solid var(--dsw-alias-border-l1)}
.dcnb-vpn-exit code{overflow-wrap:anywhere;user-select:text}
.dcnb-vpn-main{display:flex;align-items:center;gap:20px;flex-wrap:wrap;padding:22px 10px}
.dcnb-vpn-tip,.dcnb-vpn-result{font-size:12px;color:var(--dsw-alias-label-secondary)}
.dcnb-vpn-state{font-size:23px;font-weight:600;margin:2px 0}
.dcnb-vpn-power,.dcnb-vpn-action{border:0;border-radius:9px;color:#fff;background:var(--vpn-accent);cursor:pointer;font:inherit;padding:7px 15px;transition:transform .15s,opacity .15s}
.dcnb-vpn-power{width:66px;height:66px;display:grid;place-items:center;border-radius:50%;box-shadow:0 0 0 7px color-mix(in srgb,var(--vpn-accent) 12%,transparent),0 4px 14px color-mix(in srgb,var(--vpn-accent) 26%,transparent)}
.dcnb-vpn-power:active,.dcnb-vpn-action:active{transform:scale(.96)}
.dcnb-vpn button:disabled{cursor:default;opacity:.5}
.dcnb-vpn summary{cursor:pointer;font-weight:550}
.dcnb-vpn-device>*+*{margin-top:9px}
.dcnb-vpn-device .dcnb-select{max-width:100%}
.dcnb-vpn-device summary{font-size:12px;color:var(--dsw-alias-label-secondary)}
.dcnb-vpn details[open]>*+*,.dcnb-vpn-top .dcnb-banner{margin-top:12px}
.dcnb-vpn pre{max-height:180px;overflow:auto;padding:12px;background:var(--dsw-alias-bg-base);border-radius:9px}
.dcnb-vpn-tools{margin:14px 0;gap:6px}
.dcnb-vpn-tools input{min-width:145px}
.dcnb-vpn-list{max-height:clamp(220px,35vh,520px);overflow:auto}
.dcnb-vpn-repo{display:grid;align-items:center;gap:12px;grid-template-columns:minmax(0,1fr) 120px minmax(110px,24%);border-top:1px solid var(--dsw-alias-border-l1);padding:10px 8px}
.dcnb-vpn-repo label{cursor:pointer;display:flex;align-items:center;gap:10px}
.dcnb-vpn-repo input[type=checkbox]{accent-color:var(--vpn-accent);flex:none;width:15px;height:15px}
.dcnb-vpn-repo[data-selected=true],.dcnb-vpn-confirm{background:color-mix(in srgb,var(--vpn-accent) 6%,transparent)}
.dcnb-vpn-result{text-align:right}
.dcnb-vpn-saved{display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap}
.dcnb-vpn-result[data-ready=true]{color:var(--dsw-alias-state-success-primary)}
.dcnb-vpn-result[data-error=true]{color:var(--dsw-alias-state-error-primary)}
.dcnb-vpn-confirm{padding:16px;border-radius:10px;margin:12px 0}
.dcnb-vpn-confirm .dcnb-row{margin-top:12px}
@media(max-width:740px){
 .dcnb-vpn .dcnb-card,.dcnb-vpn-top{padding:12px}
 .dcnb-vpn-repo{grid-template-columns:minmax(0,1fr) 94px;gap:6px}
 .dcnb-vpn-result{grid-column:1/-1;text-align:left;padding-left:32px}
 .dcnb-vpn-main{gap:15px}
}
.dcnb-card{background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);border-radius:12px;padding:14px}
.dcnb-card h2{margin:0 0 10px;font-size:13px;font-weight:600}
.dcnb-row{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
.dcnb-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px}
.dcnb-muted{color:var(--dsw-alias-label-secondary)}
.dcnb-mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;white-space:pre-wrap}
/* Buttons never read as blank white: the fill is a tinted surface, the border
   carries the tone, and the label keeps contrast in both themes. */
/* 按钮：**全部空心**。
   常态完全透明 —— 不要边框、不要底色，只有文字浮在页面上。
   悬停浮出一层很淡的底色，按下更深一点，展开中的按钮保持浅底。
   这样一排按钮不会变成几块方块压住头部，形状只在用到时出现。 */
.dcnb-btn{appearance:none;border:0 !important;outline:none;box-shadow:none;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:1.4;padding:7px 14px;border-radius:10px;cursor:pointer;text-align:center;transition:background .15s ease,color .15s ease}
.dcnb-btn:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dcnb-btn:active{background:var(--dsw-alias-interactive-bg-active)}
/* 主按钮：空心，靠字重区分层级。 */
.dcnb-btn[data-tone=primary]{border:0 !important;outline:none;box-shadow:none;background:transparent;color:var(--dsw-alias-label-primary);font-weight:500}
.dcnb-btn[data-tone=primary]:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dcnb-btn[data-tone=primary]:active{background:var(--dsw-alias-interactive-bg-active)}
.dcnb-btn[data-tone=danger]{border:0;color:var(--dsw-alias-state-error-primary);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 11%,transparent)}
.dcnb-btn[data-tone=danger]:hover{background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 18%,transparent)}
/* 展开中的按钮：保持一层浅底，让人知道这个面板是从这儿打开的。 */
.dcnb-btn[data-tone=primary][data-open=true]{border:0 !important;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
/* 兜底：用三重选择器 + !important 压过宿主可能存在的 button 全局样式。
   （宿主给原生 button 加 border/background 时，单靠类选择器有时不够） */
/* 兜底：压掉宿主可能给原生 button 加的边框。
   只压「边框」这一件事，**不碰 background** —— 各 tone 的底色/悬停由后面的
   规则各自决定（比如 blue 的淡蓝 hover），在这里统一写死会互相打架。 */
button.dcnb-btn:not([data-tone=blue]){border:none !important;border-width:0 !important;outline:none !important}
button.dcnb-btn[data-tone=primary],button.dcnb-btn[data-tone=danger]{border:none !important;border-width:0 !important}
/* 蓝色按钮：给「一键开通」这类**终点操作**用。
   半透明蓝底 + 蓝色描边 + 蓝字 + 一点外发光 —— 在深色背景上会「亮」起来，
   但底色始终带透明度，能透出页面底色，不是一块死实的实心块。 */
.dcnb-btn[data-tone=blue]{
  background:color-mix(in srgb,#2f7cf6 18%,transparent);
  color:#7cb8ff;
  font-weight:600;
  border:1px solid color-mix(in srgb,#2f7cf6 55%,transparent) !important;
  box-shadow:0 0 0 0 color-mix(in srgb,#2f7cf6 0%,transparent),0 2px 10px -2px color-mix(in srgb,#2f7cf6 35%,transparent);
  transition:background .15s ease,color .15s ease,border-color .15s ease,box-shadow .15s ease;
}
.dcnb-btn[data-tone=blue]:hover{
  background:color-mix(in srgb,#2f7cf6 30%,transparent);
  color:#a5cdff;
  border-color:color-mix(in srgb,#2f7cf6 78%,transparent) !important;
  box-shadow:0 0 0 3px color-mix(in srgb,#2f7cf6 16%,transparent),0 4px 16px -3px color-mix(in srgb,#2f7cf6 55%,transparent);
}
.dcnb-btn[data-tone=blue]:active{
  background:color-mix(in srgb,#2f7cf6 40%,transparent);
  box-shadow:0 0 0 2px color-mix(in srgb,#2f7cf6 20%,transparent);
}
.dcnb-btn:disabled{opacity:.4;cursor:default}
.dcnb-btn:focus-visible{outline:none;box-shadow:0 0 0 3px color-mix(in srgb,var(--dsw-alias-label-primary) 22%,transparent)}
.dcnb-input,.dcnb-select{box-sizing:border-box;font:inherit;font-size:12px;padding:6px 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);min-width:0}
.dcnb-input{flex:1}
/* The QR sits on white in both themes: a code drawn in the panel's text colour is
   unscannable on a dark surface. */
.dcnb-qr{display:grid;place-items:center;padding:16px;background:#fff;border-radius:14px;width:fit-content;box-shadow:0 2px 10px #0000001a;margin:0 auto}
.dcnb-qr svg{display:block}

.dcnb-login{display:flex;flex-direction:column;align-items:center;gap:16px;padding:8px 0 4px;max-width:420px;margin:0 auto;text-align:center}
.dcnb-login-head{display:flex;flex-direction:column;align-items:center;gap:6px}
.dcnb-login-head h3{margin:0;font-size:15px;font-weight:600}
.dcnb-login-head p{margin:0;font-size:12px;line-height:1.6;color:var(--dsw-alias-label-secondary);max-width:34ch}
.dcnb-login-mark{display:grid;place-items:center;width:52px;height:52px;border-radius:15px;color:#e8eaed;background:#2b2f36;border:1px solid #3a3f47}
.dcnb-qr-placeholder{display:grid;place-items:center;width:180px;height:180px;border-radius:14px;border:1px dashed var(--dsw-alias-border-l2);color:var(--dsw-alias-label-caption);background:var(--dsw-alias-interactive-bg-hover)}
.dcnb-login-actions{display:flex;flex-direction:column;align-items:center;gap:6px;width:100%}
.dcnb-btn-lg{border:0 !important;padding:9px 26px;font-size:13px;border-radius:10px;min-width:180px}
.dcnb-login-notes{list-style:none;margin:2px 0 0;padding:0;display:flex;flex-direction:column;gap:3px;font-size:11px;color:var(--dsw-alias-label-caption)}
.dcnb-login-notes li::before{content:'·';margin-right:6px;opacity:.6}
.dcnb-banner{display:flex;gap:8px;align-items:flex-start;padding:8px 10px;border-radius:8px;font-size:12px;border:1px solid var(--dsw-alias-border-l1)}
.dcnb-banner[data-tone=error]{color:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-state-error-primary)}
.dcnb-banner[data-tone=ok]{color:var(--dsw-alias-state-success-primary);border-color:var(--dsw-alias-state-success-primary)}
.dcnb-list{display:flex;flex-direction:column;gap:8px}
.dcnb-item{display:flex;flex-wrap:wrap;gap:10px;align-items:flex-start;padding:10px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-base)}
.dcnb-item .dcnb-main{flex:1;min-width:0}
.dcnb-item .dcnb-title{display:flex;gap:8px;align-items:center;font-weight:600;font-size:12.5px}
.dcnb-tag{font-size:10.5px;padding:1px 6px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary)}
.dcnb-tag[data-tone=ok]{color:var(--dsw-alias-state-success-primary);border-color:var(--dsw-alias-state-success-primary)}
.dcnb-tag[data-tone=warn]{color:var(--dsw-alias-state-warn-primary);border-color:var(--dsw-alias-state-warn-primary)}
.dcnb-tag[data-tone=err]{color:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-state-error-primary)}
.dcnb-meter{height:6px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);overflow:hidden;margin-top:6px}
.dcnb-meter span{display:block;height:100%;background:#5c646f}
.dcnb-meter span[data-sev=warning]{background:var(--dsw-alias-state-warn-primary)}
.dcnb-meter span[data-sev=critical]{background:var(--dsw-alias-state-error-primary)}
.dcnb-kv{display:grid;grid-template-columns:auto 1fr;gap:4px 12px;font-size:12px}
.dcnb-kv dt{color:var(--dsw-alias-label-secondary)}
.dcnb-kv dd{margin:0;word-break:break-all}
.dcnb-empty{padding:24px;text-align:center;color:var(--dsw-alias-label-secondary);font-size:12px}
.dcnb-combo{position:relative;min-width:0;flex:1}
.dcnb-combo-trigger{display:flex;align-items:center;gap:8px;width:100%;box-sizing:border-box;font:inherit;font-size:12px;padding:6px 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);cursor:pointer;text-align:left}
.dcnb-combo-trigger:hover{border-color:var(--dsw-alias-border-l3)}
.dcnb-combo[data-open=true] .dcnb-combo-trigger{border-color:var(--dsw-alias-label-primary);box-shadow:0 0 0 3px color-mix(in srgb,var(--dsw-alias-label-primary) 10%,transparent)}
.dcnb-combo-trigger:disabled{opacity:.5;cursor:default}
.dcnb-combo-value{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dcnb-combo-value[data-placeholder=true]{color:var(--dsw-alias-label-caption)}
.dcnb-combo-caret{flex:0 0 auto;opacity:.55;transition:transform .15s ease}
.dcnb-combo[data-open=true] .dcnb-combo-caret{transform:rotate(180deg)}
.dcnb-combo-pop{position:absolute;z-index:40;top:calc(100% + 4px);left:0;right:0;min-width:220px;max-height:260px;overflow:auto;padding:4px;border-radius:10px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);box-shadow:0 10px 28px #00000033}
.dcnb-combo-search{width:100%;box-sizing:border-box;font:inherit;font-size:12px;padding:6px 8px;margin-bottom:4px;border-radius:7px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary)}
.dcnb-combo-list{list-style:none;margin:0;padding:0}
.dcnb-combo-opt{display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:7px;font-size:12px;cursor:pointer;color:var(--dsw-alias-label-primary)}
.dcnb-combo-opt[data-active=true]{background:var(--dsw-alias-interactive-bg-hover-accent)}
.dcnb-combo-opt[data-selected=true]{font-weight:600}
.dcnb-combo-opt .dcnb-combo-opt-main{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dcnb-combo-opt .dcnb-combo-opt-sub{flex:0 0 auto;font-size:10.5px;color:var(--dsw-alias-label-caption)}
.dcnb-combo-none{padding:10px 8px;text-align:center;font-size:11.5px;color:var(--dsw-alias-label-caption)}
.dcnb-detail{margin:8px 0 0;padding:8px 10px;border-radius:9px;border:1px dashed var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-0,var(--dsw-alias-bg-base))}
/* 「再添加一个账号」：面板本来就存得下多个账号，缺的只是一个入口。 */
.dcnb-seg{display:inline-flex;gap:2px;padding:2px;border-radius:9px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base)}
.dcnb-seg button{appearance:none;border:0;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;padding:5px 12px;border-radius:7px;cursor:pointer}
.dcnb-seg button[data-active=true]{background:var(--dsw-alias-interactive-bg-hover-accent);color:var(--dsw-alias-label-primary);font-weight:600}
.dcnb-check{display:flex;align-items:flex-start;gap:7px;font-size:11.5px;line-height:1.55;color:var(--dsw-alias-label-secondary);cursor:pointer}
.dcnb-check input{margin:2px 0 0;flex:0 0 auto}
.dcnb-add-qr{display:flex;flex-direction:column;align-items:center;gap:12px;padding:4px 0;text-align:center}
.dcnb-market-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:8px;margin-top:10px}
.dcnb-tpl{appearance:none;text-align:left;font:inherit;display:flex;flex-direction:column;gap:6px;padding:10px;border-radius:10px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);cursor:pointer;transition:border-color .15s ease,background .15s ease}
.dcnb-tpl:hover{border-color:var(--dsw-alias-border-l3);background:var(--dsw-alias-interactive-bg-hover)}
.dcnb-tpl[data-active=true]{border-color:#4a505a}
.dcnb-tpl-head{display:flex;align-items:center;gap:7px;min-width:0}
.dcnb-tpl-icon{width:20px;height:20px;border-radius:5px;object-fit:contain;flex:0 0 auto;background:var(--dsw-alias-bg-layer-2)}
/* 制品库列表行：纯文字，悬停才浮现底色。 */
/* NPC 表单：两列对齐，段落之间留白。 */
/* 角色列表：每个模型一行，左名右指标。 */
.dcnb-npclist{display:flex;flex-direction:column;gap:2px}
.dcnb-npcitem{
  appearance:none;border:0;background:transparent;
  display:flex;align-items:center;justify-content:space-between;gap:12px;
  padding:8px 12px;border-radius:10px;cursor:pointer;
  font:inherit;font-size:12px;color:var(--dsw-alias-label-primary);
  transition:background .15s ease;
}
.dcnb-npcitem:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dcnb-npcitem[data-on=true]{background:color-mix(in srgb,#2f7cf6 16%,transparent)}
.dcnb-npcname{display:flex;align-items:center;gap:6px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dcnb-npcbadge{font-size:9.5px;padding:1px 6px;border-radius:999px;font-family:system-ui,sans-serif;font-weight:600;flex:0 0 auto}
.dcnb-npcbadge[data-kind=free]{background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 20%,transparent);color:var(--dsw-alias-state-success-primary)}
.dcnb-npcbadge[data-kind=vip]{background:color-mix(in srgb,#e0a33a 20%,transparent);color:#e0a33a}
.dcnb-npcbadge[data-kind=unmeasured]{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-caption)}
.dcnb-npcstats{display:flex;align-items:center;gap:10px;flex:0 0 auto;font-size:10.5px;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}
.dcnb-npcstat[data-kind=tps]{color:var(--dsw-alias-state-success-primary)}
/* 单次扣费：用警示色，提醒这玩意是要花钱的。 */
.dcnb-npcstat[data-kind=credit]{color:#e0a33a;font-variant-numeric:tabular-nums}
.dcnb-npcgrid{display:flex;flex-direction:column;gap:14px;margin-bottom:14px}
.dcnb-npcrow{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:12px}
.dcnb-npcfull{display:block}
.dcnb-npclabel{display:flex;flex-direction:column;gap:5px;font-size:11px;color:var(--dsw-alias-label-secondary);min-width:0}
.dcnb-npcstatic{padding:7px 0;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;color:var(--dsw-alias-label-secondary)}
.dcnb-life{container-type:inline-size;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
.dcnb-life .dcnb-muted,.dcnb-life-content{font-size:12px;line-height:1.6}
.dcnb-life-toolbar{border-bottom:1px solid var(--dsw-alias-border-l1);padding-bottom:8px}
.dcnb-life .dcnb-title{flex-wrap:wrap;min-width:0}
.dcnb-life-switch{display:inline-flex;align-items:center;gap:6px}
.dcnb-life-switch span{display:flex;align-items:center;width:28px;height:16px;box-sizing:border-box;padding:2px;border-radius:12px;background:var(--dsw-alias-label-caption)}
.dcnb-life-switch span:before{content:"";background:white;border-radius:50%;width:12px;height:12px}
.dcnb-life-switch[aria-checked=true] span{background:var(--dsw-alias-state-success-primary);justify-content:flex-end}
.dcnb-life-instance{font-size:12px;margin:8px 0}
.dcnb-life-instance .dcnb-meter{margin:6px 0;background:var(--dsw-alias-border-l1)}
.dcnb-life-warning{color:var(--dsw-alias-state-warn-primary)}
.dcnb-life-result{margin:6px 0;font-size:12px}
.dcnb-life-tools>.dcnb-row{gap:4px}
.dcnb-life-tools .dcnb-btn,.dcnb-life-switch{padding:6px 9px}
.dcnb-life-content{margin-top:6px;border-top:1px solid var(--dsw-alias-border-l1);padding-top:10px}
.dcnb-life-content p{margin:0 0 8px}
.dcnb-life-content>:last-child{margin-bottom:0}
.dcnb-life-content .dcnb-item+.dcnb-item{margin-top:8px}
.dcnb-life-content .dcnb-kv{grid-template-columns:auto minmax(0,1fr);margin:0 0 8px}
.dcnb-life pre{max-height:260px;overflow:auto;padding:10px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px}
@container (max-width:480px){
  .dcnb-life-toolbar{gap:4px}
  .dcnb-life-toolbar .dcnb-muted{width:100%}
  .dcnb-life-switch{padding-left:0}
  .dcnb-life .dcnb-row{row-gap:4px}
}
.dcnb-regrow{display:flex;align-items:center;gap:12px;padding:7px 10px;border-radius:10px;transition:background .15s ease}
.dcnb-regrow:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dcnb-regrow-name{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;font-weight:500;color:var(--dsw-alias-label-primary);flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dcnb-regrow-meta{font-size:11px;color:var(--dsw-alias-label-secondary);flex:0 0 auto}
.dcnb-regrow-meta:last-child{margin-left:auto}
.dcnb-tpl-dot{display:grid;place-items:center;width:20px;height:20px;border-radius:5px;flex:0 0 auto;font-size:11px;font-weight:700;color:#c9d1d9;background:#2b2f36}
.dcnb-tpl-name{font-size:12.5px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dcnb-tpl-desc{font-size:11.5px;line-height:1.5;color:var(--dsw-alias-label-secondary);display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.dcnb-tpl-foot{display:flex;align-items:center;gap:5px;flex-wrap:wrap}
.dcnb-tags{display:flex;gap:5px;flex-wrap:wrap;margin:2px 0 4px}
.dcnb-chip{appearance:none;font:inherit;font-size:11px;padding:3px 9px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;white-space:nowrap}
.dcnb-chip:hover{border-color:var(--dsw-alias-border-l3);color:var(--dsw-alias-label-primary)}
.dcnb-chip[data-active=true]{background:#2b2f36;border-color:#3a3f47;color:#e8eaed;font-weight:600}
.dcnb-link{color:var(--dsw-alias-label-primary);text-decoration:underline;text-decoration-color:var(--dsw-alias-border-l3);text-underline-offset:2px;font-size:12px;word-break:break-all}
.dcnb-link:hover{text-decoration:underline}
.dcnb-code{margin:0;padding:10px;border-radius:8px;overflow:auto;max-height:360px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;line-height:1.55;background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l1);white-space:pre}
.dcnb-steps{display:flex;flex-direction:column;gap:4px;padding:8px 10px;border-radius:9px;border:1px dashed var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base)}
.dcnb-step{display:flex;align-items:baseline;gap:8px;font-size:11.5px}
.dcnb-step-dot{width:7px;height:7px;border-radius:50%;flex:0 0 auto;background:var(--dsw-alias-label-caption)}
.dcnb-step[data-state=ok] .dcnb-step-dot{background:var(--dsw-alias-state-success-primary)}
.dcnb-step[data-state=failed] .dcnb-step-dot{background:var(--dsw-alias-state-error-primary)}
.dcnb-step-name{font-weight:600;min-width:72px}
.dcnb-step-detail{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10.5px}
/* NPC 任务：列表、执行过程、结果回复 */
.dcnb-npc-latest{display:flex;align-items:center;gap:10px;padding:12px;cursor:pointer;border-radius:12px;font:inherit;color:inherit;text-align:left;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);min-width:0}
.dcnb-npc-latest .dcnb-link{flex:none;font-size:12px}
.dcnb-task-list{display:flex;flex-direction:column;gap:8px;max-height:420px;overflow:auto}
.dcnb-task-list .dcnb-task{flex:none;min-width:0}
.dcnb-task-list .dcnb-task-meta{max-width:100%}
.dcnb-task{display:flex;flex-direction:column;gap:7px;padding:11px 12px;border-radius:12px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base);cursor:pointer;text-align:left;font:inherit;color:inherit;transition:border-color .15s ease,background .15s ease}
.dcnb-task:hover{background:var(--dsw-alias-bg-layer-2)}
.dcnb-task[data-selected=true]{border-color:var(--dsw-alias-border-selected, var(--dsw-alias-label-primary));background:var(--dsw-alias-bg-layer-2)}
.dcnb-task-head{display:flex;align-items:center;gap:8px;min-width:0}
.dcnb-task-title{font-size:12.5px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:0}
.dcnb-task-meta{font-size:10.5px;color:var(--dsw-alias-label-secondary);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dcnb-task-last{display:flex;align-items:baseline;gap:4px;min-width:0;font-size:11px;color:var(--dsw-alias-label-secondary)}
.dcnb-task-last b{font-weight:500;color:var(--dsw-alias-label-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dcnb-progress{height:5px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);overflow:hidden}
.dcnb-progress span{display:block;height:100%;background:var(--dsw-alias-state-success-primary);transition:width .25s ease}
.dcnb-progress span[data-tone=warn]{background:var(--dsw-alias-state-warn-primary)}
.dcnb-progress span[data-tone=err]{background:var(--dsw-alias-state-error-primary)}
.dcnb-output{margin:0;padding:10px;border-radius:9px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;line-height:1.5;white-space:pre-wrap;word-break:break-word;max-height:360px;overflow:auto}
.dcnb-npcd-head{display:flex;align-items:flex-start;gap:10px;min-width:0;margin-bottom:8px}
.dcnb-npcd-title{flex:1;min-width:0;font-size:13.5px;font-weight:600;line-height:1.55;word-break:break-word}
.dcnb-npcd-sub{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:3px;font-size:11px;font-weight:400;color:var(--dsw-alias-label-secondary)}
.dcnb-npcd-sub code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10.5px}
.dcnb-npcd-stats{display:flex;gap:6px;flex-wrap:wrap;margin:10px 0 8px}
.dcnb-stat{display:inline-flex;align-items:baseline;gap:5px;padding:3px 9px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);font-size:10.5px;color:var(--dsw-alias-label-secondary)}
.dcnb-stat b{font-weight:600;color:var(--dsw-alias-label-primary);font-size:11px}
.dcnb-steps{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 4px}
.dcnb-step-chip{display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);font-size:10.5px;color:var(--dsw-alias-label-secondary)}
.dcnb-step-chip i{width:6px;height:6px;border-radius:50%;flex:0 0 auto;background:var(--dsw-alias-label-caption)}
.dcnb-step-chip[data-state=running] i{background:var(--dsw-alias-state-warn-primary)}
.dcnb-step-chip[data-state=success] i{background:var(--dsw-alias-state-success-primary)}
.dcnb-step-chip[data-state=error] i{background:var(--dsw-alias-state-error-primary)}
.dcnb-step-chip[data-state=skipped]{opacity:.55}
.dcnb-step-chip em{font-style:normal;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10px;color:var(--dsw-alias-label-caption)}
.dcnb-npc-heading{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:16px 0 8px;font-size:12px;font-weight:600}
.dcnb-npc-heading .dcnb-muted{font-weight:400;font-size:10.5px}
.dcnb-flow{display:flex;flex-direction:column;gap:8px}
.dcnb-flow-start{display:flex;align-items:center;gap:8px;padding:1px 0;font-size:11.5px;line-height:1.6;color:var(--dsw-alias-label-secondary)}
.dcnb-flow-start i{width:8px;height:8px;border-radius:50%;flex:0 0 auto;background:var(--dsw-alias-state-success-primary);box-shadow:0 0 0 3px color-mix(in srgb, var(--dsw-alias-state-success-primary) 16%, transparent)}
.dcnb-flow-start span:first-of-type{flex:1;min-width:0}
.dcnb-turn{padding:9px 11px;border-radius:10px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base)}
.dcnb-turn[data-final=true]{background:var(--dsw-alias-bg-layer-2)}
.dcnb-turn-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:5px;font-size:11px;color:var(--dsw-alias-label-secondary)}
.dcnb-turn-no{font-size:11.5px;font-weight:600;color:var(--dsw-alias-label-primary)}
.dcnb-turn-at{margin-left:auto;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10px;color:var(--dsw-alias-label-caption)}
.dcnb-act{display:flex;align-items:flex-start;gap:8px;padding:5px 0}
.dcnb-act + .dcnb-act{border-top:1px dashed var(--dsw-alias-border-l1)}
.dcnb-act-mark{width:6px;height:6px;border-radius:50%;flex:0 0 auto;margin-top:6px;background:var(--dsw-alias-label-primary)}
.dcnb-act[data-ok=false] .dcnb-act-mark{background:var(--dsw-alias-state-error-primary)}
.dcnb-act-main{flex:1;min-width:0}
.dcnb-act-text{font-size:12px;line-height:1.6;word-break:break-word}
.dcnb-act-cmd{margin-top:3px}
.dcnb-act-cmd summary{width:fit-content;font-size:10.5px;color:var(--dsw-alias-label-secondary);cursor:pointer}
.dcnb-act-cmd pre{margin:4px 0 0;padding:6px 8px;border-radius:6px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10.5px;line-height:1.55;white-space:pre-wrap;word-break:break-word;color:var(--dsw-alias-label-secondary);max-height:160px;overflow:auto}
.dcnb-reply-card{padding:14px 16px;border-radius:12px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2)}
.dcnb-reply-card[data-tone=draft]{border-style:dashed}
.dcnb-npc-reply{font-size:12.5px;line-height:1.75;color:var(--dsw-alias-label-primary);word-break:break-word;max-height:520px;overflow:auto}
.dcnb-npc-reply > :first-child{margin-top:0}
.dcnb-npc-reply > :last-child{margin-bottom:0}
.dcnb-md-p{margin:0 0 9px}
.dcnb-md-head{margin:15px 0 6px;font-weight:600;line-height:1.45}
.dcnb-md-head[data-level="1"]{font-size:15.5px}
.dcnb-md-head[data-level="2"]{font-size:14px}
.dcnb-md-head[data-level="3"]{font-size:13px}
.dcnb-md-head[data-level="4"]{font-size:12.5px}
.dcnb-md-sub{margin:11px 0 4px;font-size:12.5px;font-weight:600;line-height:1.55}
.dcnb-md-list{margin:0 0 9px;padding-left:20px;display:flex;flex-direction:column;gap:4px}
.dcnb-md-list li{line-height:1.65}
.dcnb-md-pre{margin:0 0 9px;padding:10px 12px;border-radius:8px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;line-height:1.55;white-space:pre-wrap;word-break:break-word;overflow:auto}
.dcnb-md-code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;padding:1px 5px;border-radius:5px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base);word-break:break-word}
.dcnb-md-hr{margin:12px 0;border:0;border-top:1px solid var(--dsw-alias-border-l1)}
.dcnb-md-quote{margin:0 0 9px;padding:4px 10px;border-left:2px solid var(--dsw-alias-border-l3);color:var(--dsw-alias-label-secondary)}
.dcnb-raw{margin-top:10px}
.dcnb-raw summary{width:fit-content;font-size:11px;color:var(--dsw-alias-label-secondary);cursor:pointer}
.dcnb-npc-note{margin:0;padding:10px 12px;border-radius:9px;border:1px dashed var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base);font-size:11.5px;line-height:1.6;color:var(--dsw-alias-label-secondary)}
@media (max-width: 767px){
  .dcnb-head{padding:12px 14px 10px}
  .dcnb-body{padding:12px 14px 24px}
  .dcnb-npcrow{grid-template-columns:minmax(0,1fr)}
  .dcnb-kv{grid-template-columns:auto minmax(0,1fr)}
}
@media (pointer: coarse){
  .dcnb-input,.dcnb-select{font-size:max(16px,1em)}
}
`

    // ---------------------------------------------------------------- helpers

    function readPath(source, path) {
      let node = source
      for (const key of path.split('.')) {
        if (node === null || node === undefined) return undefined
        node = node[key]
      }
      return node
    }

    /**
     * API base follows the page's own base URI so reverse-proxy prefix mounts,
     * the Desktop shell (dsh-app://app/) and the normal root deployment all work.
     * DSH sets <base href="./">; document.baseURI is the mount directory.
     * An exact Fetch route /api/dsh-cnb.api is registered on Connection's shared
     * `/api` channel; it handles authentication + Host/Origin fence for every carrier.
     * Fall back to the legacy prefix /dsh-cnb/api if the exact route is unavailable
     * (older host runtime or reverse proxy that doesn't forward the shared channel).
     */
    function apiBase() {
      if (typeof document !== 'undefined' && document.baseURI) {
        try {
          const base = new URL('api/dsh-cnb.api', document.baseURI)
          return base.pathname
        } catch {
          // fall through
        }
      }
      return '/api/dsh-cnb.api'
    }

    function legacyApiBase() {
      if (typeof document !== 'undefined' && document.baseURI) {
        try {
          return new URL('dsh-cnb/api', document.baseURI).pathname
        } catch {
          // fall through
        }
      }
      return '/dsh-cnb/api'
    }

    // Keep job IDs in the query on both transports, including prefix mounts.
    function apiUrl(base, op, exact) {
      const index = op.indexOf('?')
      const name = encodeURIComponent(index < 0 ? op : op.slice(0, index))
      const query = index < 0 ? '' : op.slice(index + 1)
      const path = exact ? base + '?op=' + name : base + '/' + name
      return query ? path + (exact ? '&' : '?') + query : path
    }

    const AUTH_EXPIRED_EVENT = 'dcnb-auth-expired'

    async function callApi(op, input, method) {
      const useMethod = method ?? (input === undefined ? 'GET' : 'POST')
      const send = async (url, asExact) => {
        const opts = {
          method: useMethod,
          credentials: 'same-origin',
          headers: input === undefined
            ? { accept: 'application/json' }
            : { accept: 'application/json', 'content-type': 'application/json' },
          body: input === undefined ? undefined : JSON.stringify(input),
        }
        return fetch(apiUrl(url, op, asExact), opts)
      }
      let response
      try {
        response = await send(apiBase(), true)
        // If the host predates the exact route it returns 404 or a non-JSON 404 page;
        // retry once on the legacy prefix route.
        if (response.status === 404 && apiBase() !== legacyApiBase()) {
          response = await send(legacyApiBase(), false)
        }
      } catch (networkError) {
        // Desktop / restricted origins may not allow the exact route; try legacy once.
        if (apiBase() !== legacyApiBase()) {
          try {
            response = await send(legacyApiBase(), false)
          } catch {
            throw new Error(`接口不可达：${networkError?.message ?? networkError}`)
          }
        } else {
          throw new Error(`接口不可达：${networkError?.message ?? networkError}`)
        }
      }
      if (response.status === 401) {
        try { window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT)) } catch {}
        throw new Error('DSH 登录已过期：请重新打开 dsh web 启动时打印的带 token 地址，或在已登录设备的 Settings → Remote connection 生成登录链接')
      }
      if (response.status === 403) {
        throw new Error('请求被拒绝：当前 Host 不受信任或来源校验失败，请检查反向代理是否保留 Host 并配置 --trusted-host')
      }
      if (response.status === 503) {
        throw new Error('DSH 登录检查暂不可用，请稍后重试')
      }
      const text = await response.text()
      let payload
      try {
        payload = text === '' ? {} : JSON.parse(text)
      } catch {
        throw new Error(`接口返回非 JSON（HTTP ${response.status}）：${text.slice(0, 200)}`)
      }
      if (!payload.ok) throw new Error(payload.error ?? `HTTP ${response.status}`)
      if (['accounts.switch', 'accounts.remove', 'login.logout', 'login.importToken', 'cloud.provision', 'cloud.wire'].includes(op) ||
          (op === 'login.poll' && payload.result?.state === 'confirmed')) window.dispatchEvent(new Event('dcnb-credit-change'))
      return payload.result
    }

    /**
     * 提交一个**后台任务**并等它完成。
     *
     * 起因：面板报「接口返回非 JSON：Socket timeout, timeout: 60000ms」。
     * 部署与刷新地址原来同步阻塞在 HTTP 请求里（默认等 240 / 30 秒），
     * 客户端的 60 秒超时必然先到 —— 拿到的是一个被掐断的 socket，
     * 解析成 JSON 自然失败，于是报出那句看不懂的话。
     *
     * 现在服务端立刻回 `{ accepted, job }`，这里轮询 `market.job`：
     *   · 每 2 秒问一次，15 分钟没结果就放弃（比无限等好）；
     *   · 中途把已跑的秒数回传给调用方，界面可以显示进度；
     *   · 任务失败时抛出服务端给的**真实原因**，而不是一句超时。
     *
     * @param {string} op 触发操作的 op 名
     * @param {object} input 参数
     * @param {(elapsedMs: number) => void} [onTick] 进度回调
     */
    async function callApiJob(op, input, onTick) {
      const started = await callApi(op, input)
      if (started?.job === undefined) return started
      const id = started.job
      const deadline = Date.now() + 15 * 60 * 1000
      while (Date.now() < deadline) {
        await new Promise((resolve) => window.setTimeout(resolve, 2000))
        const view = await callApi(`market.job?id=${encodeURIComponent(id)}`)
        if (typeof onTick === 'function') onTick(view.elapsedMs ?? 0)
        if (view.state === 'done') return view.result
        if (view.state === 'failed') throw new Error(view.error ?? '任务失败')
      }
      throw new Error(`任务 ${id} 超过 15 分钟还没完成；它仍在后台运行，稍后点「刷新地址」查看结果`)
    }

    function formatBytes(value) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
      const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
      let number = value
      let unit = 0
      while (number >= 1024 && unit < units.length - 1) {
        number /= 1024
        unit += 1
      }
      return `${number.toFixed(number >= 100 || unit === 0 ? 0 : 1)} ${units[unit]}`
    }

    function formatCoreSeconds(value) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
      const hours = value / 3600
      if (hours >= 1) return `${hours.toFixed(hours >= 100 ? 0 : 1)} 核时`
      return `${Math.round(value)} 核秒`
    }

    function formatCredit(milli) {
      if (typeof milli !== 'number' || !Number.isFinite(milli)) return '—'
      return `${(milli / 1000).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 3 })} credit`
    }

    function formatDuration(ms) {
      if (typeof ms !== 'number' || !Number.isFinite(ms)) return '—'
      const seconds = Math.round(ms / 1000)
      if (seconds < 60) return `${seconds}s`
      const minutes = Math.floor(seconds / 60)
      if (minutes < 60) return `${minutes}m${seconds % 60}s`
      const hours = Math.floor(minutes / 60)
      if (hours < 48) return `${hours}h${minutes % 60}m`
      // A session lifetime is measured in days, so do not report "168h".
      return `${Math.floor(hours / 24)}d${hours % 24}h`
    }

    function formatMetric(metric, value) {
      if (value === null || value === undefined) return '—'
      if (metric.unit === 'byte') return formatBytes(value)
      if (metric.unit === 'credit') return formatCredit(value)
      return formatCoreSeconds(value)
    }

    // ------------------------------------------------------------------ atoms

    function Banner({ tone = 'error', children }) {
      return h('div', { className: 'dcnb-banner', 'data-tone': tone }, h('span', null, children))
    }

    function Card({ title, extra, children }) {
      return h(
        'section',
        { className: 'dcnb-card' },
        title === undefined
          ? null
          : h('div', { className: 'dcnb-row' }, h('h2', null, title), h('span', { className: 'dcnb-spacer' }), extra),
        children,
      )
    }

    function QrCode({ qr }) {
      if (!qr || typeof qr.path !== 'string') return null
      return h(
        'div',
        { className: 'dcnb-qr' },
        h(
          'svg',
          { width: qr.size, height: qr.size, viewBox: `0 0 ${qr.size} ${qr.size}`, role: 'img', 'aria-label': 'CNB 扫码登录二维码' },
          h('rect', { width: qr.size, height: qr.size, fill: '#ffffff' }),
          h('path', { d: qr.path, fill: '#111111' }),
        ),
      )
    }


    /**
     * 带搜索的组合框 —— 替掉浏览器原生 `<datalist>`。
     *
     * ## 为什么不用 datalist
     *
     * `<datalist>` 的弹出层是**浏览器自绘**的：样式完全不可控（CSS 碰不到）、
     * 位置由浏览器决定、键盘行为各家不同、也不显示次要信息。截图里那个
     * 灰白方块弹层就是这么来的 —— 它和面板其余部分不属同一套视觉。
     *
     * ## 这个实现给了什么
     *
     *   · 触发器长得和 `dcnb-select` 一致（同一套边框、圆角、焦点环）；
     *   · 弹层自带搜索框，选项多了可以直接过滤；
     *   · ↑↓ 移动、Enter 选中、Esc 关闭；点外部关闭；
     *   · 每项可以带一行次要说明（`hint`），右侧可挂 `badge`；
     *   · 打开时自动聚焦搜索框，滚动到当前选中项。
     *
     * @param {{
     *   value: string, onChange: (next: string) => void,
     *   options: Array<{ value: string, label?: string, hint?: string, badge?: any }>,
     *   placeholder?: string, disabled?: boolean, emptyLabel?: string,
     * }} props
     */
    function ComboBox({ value, onChange, options, placeholder = '请选择', disabled = false, emptyLabel = '没有可选项' }) {
      const [open, setOpen] = useState(false)
      const [query, setQuery] = useState('')
      const [active, setActive] = useState(0)
      const root = useRef(null)
      const searchRef = useRef(null)
      const listRef = useRef(null)

      const filtered = useMemo(() => {
        const needle = query.trim().toLowerCase()
        if (needle === '') return options
        return options.filter((option) => {
          const haystack = `${option.value} ${option.label ?? ''} ${option.hint ?? ''}`.toLowerCase()
          return haystack.includes(needle)
        })
      }, [options, query])

      const current = options.find((option) => option.value === value) ?? null

      // 点外部关闭：用 pointerdown 而不是 click，避免和触发器自己的 click 打架。
      useEffect(() => {
        if (!open) return undefined
        const onDown = (event) => {
          if (root.current !== null && !root.current.contains(event.target)) setOpen(false)
        }
        document.addEventListener('pointerdown', onDown)
        return () => document.removeEventListener('pointerdown', onDown)
      }, [open])

      // 打开时聚焦搜索框，并把当前值滚进视野。
      useEffect(() => {
        if (!open) { setQuery(''); return }
        searchRef.current?.focus()
        const index = filtered.findIndex((option) => option.value === value)
        setActive(index >= 0 ? index : 0)
      }, [open])

      useEffect(() => {
        if (!open) return
        const node = listRef.current?.querySelector('[data-active=true]')
        node?.scrollIntoView({ block: 'nearest' })
      }, [active, open])

      const commit = (option) => {
        if (option === undefined) return
        onChange(option.value)
        setOpen(false)
      }

      const onKeyDown = (event) => {
        if (event.key === 'ArrowDown') {
          event.preventDefault()
          setActive((index) => Math.min(index + 1, filtered.length - 1))
        } else if (event.key === 'ArrowUp') {
          event.preventDefault()
          setActive((index) => Math.max(index - 1, 0))
        } else if (event.key === 'Enter') {
          event.preventDefault()
          commit(filtered[active])
        } else if (event.key === 'Escape') {
          event.preventDefault()
          setOpen(false)
        }
      }

      return h(
        'div',
        { className: 'dcnb-combo', 'data-open': open ? 'true' : 'false', ref: root },
        h(
          'button',
          {
            type: 'button',
            className: 'dcnb-combo-trigger',
            disabled,
            onClick: () => setOpen((wasOpen) => !wasOpen),
            onKeyDown: (event) => {
              if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                setOpen(true)
              }
            },
          },
          h('span', {
            className: 'dcnb-combo-value',
            'data-placeholder': current === null ? 'true' : 'false',
          }, current === null ? placeholder : (current.label ?? current.value)),
          current === null || current.badge === undefined ? null : current.badge,
          h('svg', {
            className: 'dcnb-combo-caret', width: 12, height: 12, viewBox: '0 0 12 12', 'aria-hidden': 'true',
          }, h('path', { d: 'M2.5 4.5L6 8l3.5-3.5', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' })),
        ),
        open
          ? h(
              'div',
              { className: 'dcnb-combo-pop', onKeyDown },
              h('input', {
                ref: searchRef,
                className: 'dcnb-combo-search',
                placeholder: '搜索…',
                value: query,
                onChange: (event) => { setQuery(event.target.value); setActive(0) },
                onKeyDown,
              }),
              filtered.length === 0
                ? h('div', { className: 'dcnb-combo-none' }, '没有匹配项')
                : h(
                    'ul',
                    { className: 'dcnb-combo-list', ref: listRef },
                    filtered.map((option, index) => h(
                      'li',
                      {
                        key: option.value,
                        className: 'dcnb-combo-opt',
                        'data-active': index === active ? 'true' : 'false',
                        'data-selected': option.value === value ? 'true' : 'false',
                        onMouseEnter: () => setActive(index),
                        onClick: () => commit(option),
                        title: option.hint ?? option.value,
                      },
                      h('span', { className: 'dcnb-combo-opt-main' }, option.label ?? option.value),
                      option.hint === undefined ? null : h('span', { className: 'dcnb-combo-opt-sub' }, option.hint),
                      option.badge === undefined ? null : option.badge,
                    )),
                  ),
            )
          : null,
      )
    }

    function Spinner({ label }) {
      return h('div', { className: 'dcnb-empty' }, label ?? '加载中…')
    }

    // ------------------------------------------------------------------ hooks

    /**
     * 面板 UI 状态持久化 hook：通过 Host 的 ui.state.get / ui.state.set
     * 存到 $DSH_HOME/dsh-cnb/ui-state.json（按账号分桶，不依赖浏览器
     * localStorage —— 桌面端/无痕模式/换浏览器也能恢复）。退出再进入面板时
     * 读回上次的当前页签、搜索词、筛选、表单草稿、选中的 NPC 任务。
     */
    const UI_STATE_DEFAULT = {
      tab: 'account',
      market: { query: '', tag: 'all', page: 1, selectedCode: '', org: '', repoName: '', cpus: '4', keepalive: '18h' },
      npc: { repo: '', npcSlug: '', npcRole: '', prompt: '', selectedTaskId: '' },
      repos: { query: '' },
      envs: { repo: '' },
      assistant: { panelWidth: 0 },
    }

    function mergeUiState(stored) {
      const source = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {}
      const out = { ...UI_STATE_DEFAULT }
      for (const key of Object.keys(UI_STATE_DEFAULT)) {
        if (key === 'tab') {
          if (typeof source.tab === 'string' && source.tab !== '') out.tab = source.tab
          continue
        }
        out[key] = {
          ...UI_STATE_DEFAULT[key],
          ...(source[key] && typeof source[key] === 'object' && !Array.isArray(source[key]) ? source[key] : {}),
        }
      }
      return out
    }

    /**
     * 读取持久化 UI 状态（组件内使用）。返回 `[ui, updateUi]`：
     *  - 初始为默认值，异步 load 后合并；
     *  - updateUi(section, patch) 合并局部字段并防抖写回 Host。
     */
    function useUiState() {
      const [ui, setUi] = useState(() => mergeUiState(null))
      const [loaded, setLoaded] = useState(false)
      const loadedRef = useRef(false)
      const pending = useRef({})
      const timer = useRef(null)
      useEffect(() => {
        let alive = true
        callApi('ui.state.get', {})
          .then((data) => {
            if (!alive) return
            loadedRef.current = true
            setUi((prev) => {
              const merged = mergeUiState({ ...prev, ...(data?.state ?? {}) })
              // 本地刚改但尚未落盘的字段优先于旧的服务端快照
              for (const key of Object.keys(pending.current)) {
                if (key === 'tab') merged.tab = pending.current.tab
                else merged[key] = { ...(merged[key] ?? {}), ...pending.current[key] }
              }
              return merged
            })
            setLoaded(true)
          })
          .catch(() => { if (alive) { loadedRef.current = true; setLoaded(true) } })
        return () => { alive = false }
      }, [])
      const flush = useCallback(() => {
        timer.current = null
        const patch = pending.current
        pending.current = {}
        if (Object.keys(patch).length === 0) return
        void callApi('ui.state.set', { state: patch }).catch(() => {})
      }, [])
      const updateUi = useCallback((section, patch) => {
        setUi((prev) => {
          const next = section === 'tab'
            ? { ...prev, tab: patch }
            : { ...prev, [section]: { ...(prev[section] ?? {}), ...patch } }
          pending.current[section] = section === 'tab' ? patch : { ...(pending.current[section] ?? {}), ...patch }
          if (loadedRef.current) {
            if (timer.current !== null) window.clearTimeout(timer.current)
            timer.current = window.setTimeout(flush, 350)
          }
          return next
        })
      }, [flush])
      // 首次加载完成后再把加载前积累的本地修改落盘
      useEffect(() => {
        if (!loaded || Object.keys(pending.current).length === 0) return
        if (timer.current !== null) window.clearTimeout(timer.current)
        timer.current = window.setTimeout(flush, 50)
      }, [loaded, flush])
      useEffect(() => () => {
        if (timer.current !== null) window.clearTimeout(timer.current)
        const patch = pending.current
        pending.current = {}
        if (Object.keys(patch).length > 0) void callApi('ui.state.set', { state: patch }).catch(() => {})
      }, [])
      return [ui, updateUi, loaded]
    }

    function useApiState(loader, deps) {
      const [state, setState] = useState({ status: 'idle', data: null, error: null })
      const [nonce, setNonce] = useState(0)
      const reload = useCallback(() => setNonce((value) => value + 1), [])
      useEffect(() => {
        let cancelled = false
        setState((previous) => ({ status: 'loading', data: previous.data, error: null }))
        loader()
          .then((data) => {
            if (!cancelled) setState({ status: 'ready', data, error: null })
          })
          .catch((error) => {
            if (!cancelled) setState({ status: 'error', data: null, error: error.message })
          })
        return () => {
          cancelled = true
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [...deps, nonce])
      return { ...state, reload }
    }

    /** Where the resolved address lists live between page loads. */
    const ADDRESS_CACHE_KEY = 'dsh-cnb.addresses.v1'
    /** Enough entries for a page of environments; older ones fall off. */
    const ADDRESS_CACHE_LIMIT = 40

    /** @returns {Record<string, { rows: Array<{kind: string, label: string, url: string, note?: string}>, error: null, portTemplate: string | null, at: number }>} */
    function readAddressCache() {
      try {
        const raw = window.localStorage.getItem(ADDRESS_CACHE_KEY)
        if (raw === null) return {}
        const parsed = JSON.parse(raw)
        if (parsed === null || typeof parsed !== 'object') return {}
        const entries = Object.entries(parsed).filter(([, value]) => value && Array.isArray(value.rows))
        entries.sort((a, b) => (b[1].at ?? 0) - (a[1].at ?? 0))
        return Object.fromEntries(entries.slice(0, ADDRESS_CACHE_LIMIT))
      } catch {
        // A corrupt or unavailable store must not break the panel.
        return {}
      }
    }

    /** @param {Record<string, unknown>} value */
    function writeAddressCache(value) {
      try {
        const entries = Object.entries(value).sort((a, b) => (b[1].at ?? 0) - (a[1].at ?? 0))
        window.localStorage.setItem(ADDRESS_CACHE_KEY, JSON.stringify(Object.fromEntries(entries.slice(0, ADDRESS_CACHE_LIMIT))))
      } catch {
        // Quota or a disabled store only costs persistence, not the feature.
      }
    }

    /**
     * The signed-out card: invitation, QR, and one clear primary action, centred.
     *
     * Laid out as a single column with a measured width so it reads as a deliberate
     * sign-in surface rather than a paragraph with a button under it. The QR sits on
     * a light tile because a dark-on-dark code cannot be scanned.
     */
    function LoginPanel({ status, busy, attempt, error, onBegin }) {
      const scanning = attempt !== null && attempt !== undefined
      /**
       * 打开就出二维码，不等点击。
       *
       * 之前这里是一个 180×180 的虚线占位框，「扫码登录」按钮点下去才去要票 ——
       * 看到的是一块空框，很像加载失败。登录界面本来就只有一个动作，把它藏到
       * 第二次点击后面没有换来任何确定性，只换来一次「是不是坏了」的怀疑。
       *
       * 只自动发起一次：失败了（断网、CNB 拒绝）就停下来显示原因，让人自己重试；
       * 反复自动重试只会把真正的原因刷掉。
       */
      const autoStarted = useRef(false)
      useEffect(() => {
        if (autoStarted.current || scanning) return
        autoStarted.current = true
        onBegin()
      }, [onBegin, scanning])

      return h(
        'div',
        { className: 'dcnb-login' },
        h(
          'div',
          { className: 'dcnb-login-head' },
          h('div', { className: 'dcnb-login-mark', 'aria-hidden': 'true' }, h(QrMark)),
          h('h3', null, scanning ? '微信扫码，等待手机确认' : '微信扫码登录 CNB'),
          h(
            'p',
            null,
            scanning
              ? '打开微信「扫一扫」，扫描下方二维码并在手机上确认。确认后插件会自动创建访问令牌并存入本机凭证库。'
              : status?.ambientToken
                ? '检测到环境变量 CNB_TOKEN，但尚未在此插件中登录。扫码后会写入凭证记录并接管。'
                : '用微信扫描下方二维码。确认后插件会自动创建访问令牌并存入本机凭证库。',
          ),
        ),
        scanning
          ? h(QrCode, { qr: attempt.qr })
          : h(
              'div',
              { className: 'dcnb-qr-placeholder', 'aria-hidden': 'true' },
              busy ? h('span', { className: 'dcnb-muted', style: { fontSize: 12 } }, '正在生成二维码…') : h(QrMark),
            ),
        h(
          'div',
          { className: 'dcnb-login-actions' },
          h(
            'button',
            { className: 'dcnb-btn dcnb-btn-lg', 'data-tone': scanning ? undefined : 'primary', onClick: onBegin, disabled: busy },
            busy ? '正在准备二维码…' : scanning ? '换一张二维码' : '微信扫码登录',
          ),
          scanning
            ? h('span', { className: 'dcnb-muted', style: { fontSize: 11 } }, '二维码约 4 分钟内有效')
            : null,
        ),
        error === null || error === undefined ? null : h(Banner, null, error),
        h(
          'ul',
          { className: 'dcnb-login-notes' },
          h('li', null, '令牌保存在本机凭证库，面板不再展示明文'),
          h('li', null, '登录会话会一并保存，令牌过期可自动重签'),
        ),
      )
    }

    /** A small QR glyph for the empty state, drawn with CSS-free inline SVG. */
    function QrMark() {
      return h(
        'svg',
        { width: 34, height: 34, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' },
        h('rect', { x: 3, y: 3, width: 7, height: 7, rx: 1.5 }),
        h('rect', { x: 14, y: 3, width: 7, height: 7, rx: 1.5 }),
        h('rect', { x: 3, y: 14, width: 7, height: 7, rx: 1.5 }),
        h('path', { d: 'M14 14h3v3h-3zM20 14v.01M14 20v.01M20 20v.01' }),
      )
    }

    /**
     * One sentence describing the gateway's real state.
     *
     * The distinction that matters: whether a token is present, and whether DSH accepted
     * a provider for it. A token adopted automatically but blocked from the config by a
     * `--patch` layer looks, from the outside, exactly like "nothing was configured" — so
     * the wording has to separate the two, or it tells someone to fetch a token they
     * already have.
     */
    function describeGatewayState(gateway, status) {
      const adoption = status?.gatewayAdoption
      const stored = gateway?.stored === true
      const repo = gateway?.repo ?? adoption?.repo ?? null

      if (stored) {
        if (adoption?.provider?.overridden === true) {
          return `网关令牌已就绪${repo ? `（${repo}）` : ''}。但 llm-pi-ai 由更高优先级的 --patch 层接管，插件不写入 provider —— 模型选择器里不会出现插件这一路，你现有的配置不受影响。`
        }
        return `网关令牌已就绪${repo ? `（${repo}）` : ''}。登录用的令牌与它分开保存，互不覆盖。`
      }
      if (adoption?.adopted === true) {
        return `已自动导入环境里的 CNB_TOKEN${repo ? `（${repo}）` : ''}，正在进行最后一步。`
      }
      if (status?.ambient?.token === false) {
        return '这个进程不在 CNB 云环境里，没有可继承的 CNB_TOKEN。在云环境里启动会自动获取；否则需要手动粘贴一个流水线令牌。'
      }
      return 'AI 网关只接受流水线令牌。点「帮我启动一个环境」会给你确切的三步。'
    }


    /**
     * One line describing the stored session's expiry.
     *
     * The lifetime is CNB's decision, read from the `Set-Cookie` its confirmation
     * returns. When it sent none, the date shown is the documented default and is
     * labelled as an estimate rather than presented as fact.
     * @param {{ stored: boolean, savedAt: string | null, expiresAt: string | null, remainingMs: number | null, source: 'server' | 'estimated' | null } | undefined} cookie
     */
    function cookieSummary(cookie) {
      if (cookie === undefined || cookie === null || cookie.stored !== true) {
        return '未保存（扫码后自动保存，到期时间由 CNB 决定）'
      }
      const left = cookie.remainingMs === null
        ? '未知'
        : cookie.remainingMs <= 0
          ? '已过期'
          : `还剩 ${formatDuration(cookie.remainingMs)}`
      const expires = cookie.expiresAt === null ? '未知' : new Date(cookie.expiresAt).toLocaleString()
      // Say where the number came from: the server sets it, so an estimate would be
      // misleading without that label.
      const basis = cookie.source === 'server' ? '' : '（按默认 7 天估算）'
      return `到期 ${expires}${basis} · ${left}`
    }

    /** Service names the doctor reports, in the panel's own words. */
    /**
     * What each account state means to a person, and how it is tinted.
     *
     * The host reports a state id derived from stored metadata, not a live probe, so
     * the label claims exactly that and no more: "可用" means a token is stored and has
     * not lapsed, not that CNB just answered.
     */
    const ACCOUNT_HEALTH = {
      ok: { label: '可用', tone: 'ok' },
      'session-only': { label: '仅会话', tone: 'warn' },
      'expired-session': { label: '已过期·可自动重签', tone: 'warn' },
      expired: { label: '已过期', tone: 'err' },
      unknown: { label: '无凭证', tone: 'err' },
    }

    /**
     * 添加一个账号：扫码或粘贴令牌，两个入口都在这里。
     *
     * 关键的一步是**加完切回原来的账号**。登录流程本身会把新账号设成当前账号
     * （扫码的人当然是想用它），但「往列表里再加一个」不是这个意思 —— 加完就
     * 把正在看的仓库、环境全换成别人的，是最容易让人以为数据丢了的瞬间。
     * 所以这里先记下添加前的当前账号，添加成功后主动切回去，只把新账号留在列表里。
     */
    function AddAccountPanel({ status, restoreTo, onDone, onCancel }) {
      const [mode, setMode] = useState('qr')
      const [attempt, setAttempt] = useState(null)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)
      const [note, setNote] = useState(null)
      const [tokenValue, setTokenValue] = useState('')
      const timer = useRef(null)

      const stop = useCallback(() => {
        if (timer.current !== null) {
          clearTimeout(timer.current)
          timer.current = null
        }
      }, [])

      useEffect(() => () => stop(), [stop])

      /**
       * 收尾：说清「加了谁」以及「现在用的是谁」。
       *
       * 添加请求带 `keepActive`，正常情况下当前账号根本没被动过（keptActive 非空）。
       * 只有一种情况要主动切回：目标是同一个账号被刷新（keptActive 为空、
       * accountId 却等于原账号）—— 那种情况下写记录本身就等于「切到它」，
       * 而它本来就是你正在用的那个，不需要动作。
       */
      const settle = useCallback(
        async (who, result) => {
          const accountId = result?.accountId ?? null
          const kept = result?.keptActive ?? null
          if (kept !== null || restoreTo === null || restoreTo === undefined || restoreTo === accountId) {
            onDone(`已添加账户：${who}，当前账号未变`)
            return
          }
          try {
            await callApi('accounts.switch', { id: restoreTo })
            onDone(`已添加账户：${who}，已切回原来的账号`)
          } catch (error_) {
            onDone(`已添加账户：${who}，但切回原账号失败：${error_.message}`)
          }
        },
        [onDone, restoreTo],
      )

      const poll = useCallback(async () => {
        try {
          const result = await callApi('login.poll', {})
          if (result.state === 'confirmed') {
            stop()
            setAttempt(null)
            const who = result.login?.user?.nickname ?? result.login?.user?.username ?? 'CNB 账号'
            const check = result.verification
            if (check !== null && check !== undefined && !check.ok) {
              setNote(
                `扫码成功（${who}），登录会话已保存，但自动签发的令牌没通过验证。` +
                  '这个账号仍可加入列表，读取操作会走会话；需要写权限时再粘贴一个手动创建的令牌。',
              )
            }
            await settle(who, result)
          } else if (result.state === 'expired') {
            stop()
            setAttempt(null)
            setError('二维码已失效，请重新生成')
          } else if (result.state === 'invalid') {
            stop()
            setAttempt(null)
            setError(result.detail?.hint ?? '这张二维码已失效，请重新生成')
          } else {
            timer.current = setTimeout(poll, 2000)
          }
        } catch (pollError) {
          stop()
          setError(pollError.message)
        }
      }, [settle, stop])

      const begin = useCallback(async () => {
        setError(null)
        setNote(null)
        setBusy(true)
        try {
          const view = await callApi('login.begin', { addOnly: true })
          setAttempt(view)
          stop()
          timer.current = setTimeout(poll, 1500)
        } catch (beginError) {
          setError(beginError.message)
        } finally {
          setBusy(false)
        }
      }, [poll, stop])

      const importToken = useCallback(async () => {
        if (tokenValue.trim() === '') return
        setBusy(true)
        setError(null)
        try {
          const result = await callApi('login.importToken', { token: tokenValue.trim(), keepActive: true })
          const who = result.login?.user?.nickname ?? result.login?.user?.username ?? 'CNB 账号'
          setTokenValue('')
          await settle(who, result)
        } catch (importError) {
          setError(importError.message)
        } finally {
          setBusy(false)
        }
      }, [settle, tokenValue])

      return h(
        Card,
        { title: '添加账户' },
        h(
          'div',
          { className: 'dcnb-row', style: { marginBottom: 10, gap: 8 } },
          h(
            'div',
            { className: 'dcnb-seg', role: 'tablist' },
            h(
              'button',
              { type: 'button', role: 'tab', 'data-active': mode === 'qr', 'aria-selected': mode === 'qr', onClick: () => { stop(); setAttempt(null); setMode('qr') } },
              '扫码登录',
            ),
            h(
              'button',
              { type: 'button', role: 'tab', 'data-active': mode === 'token', 'aria-selected': mode === 'token', onClick: () => { stop(); setAttempt(null); setMode('token') } },
              '粘贴令牌',
            ),
          ),
          h('span', { className: 'dcnb-spacer' }),
          h('button', { className: 'dcnb-btn', onClick: () => { stop(); onCancel() }, disabled: busy }, '取消'),
        ),
        error === null ? null : h(Banner, null, error),
        note === null ? null : h(Banner, { tone: 'ok' }, note),
        mode === 'qr'
          ? h(
              'div',
              { className: 'dcnb-add-qr' },
              h(
                'p',
                { className: 'dcnb-muted', style: { margin: 0, fontSize: 11.5, lineHeight: 1.7, maxWidth: '36ch' } },
                attempt === null
                  ? `用一个还没登录过的账号扫码。它会加入列表，但不会顶掉当前的「${status?.user?.nickname ?? status?.user?.username ?? '账户'}」。`
                  : '等待手机确认…确认后新账号加入列表，当前账号保持不变。',
              ),
              attempt === null
                ? h('div', { className: 'dcnb-qr-placeholder', 'aria-hidden': 'true' }, h(QrMark))
                : h(QrCode, { qr: attempt.qr }),
              h(
                'button',
                {
                  className: 'dcnb-btn dcnb-btn-lg',
                  'data-tone': 'primary',
                  onClick: begin,
                  disabled: busy,
                },
                busy ? '正在准备二维码…' : attempt === null ? '生成二维码' : '换一张二维码',
              ),
            )
          : h(
              'div',
              { className: 'dcnb-add-qr' },
              h(
                'div',
                { className: 'dcnb-row', style: { width: '100%' } },
                h('input', {
                  className: 'dcnb-input',
                  type: 'password',
                  placeholder: '粘贴 CNB 访问令牌',
                  value: tokenValue,
                  autoComplete: 'off',
                  onChange: (event) => setTokenValue(event.target.value),
                  onKeyDown: (event) => {
                    if (event.key === 'Enter') importToken()
                  },
                }),
                h('button', { className: 'dcnb-btn', 'data-tone': 'primary', onClick: importToken, disabled: busy || tokenValue.trim() === '' }, '添加'),
              ),
              h(
                'p',
                { className: 'dcnb-muted', style: { margin: 0, fontSize: 11.5, lineHeight: 1.7, maxWidth: '38ch' } },
                '在 cnb.cool/profile/token 创建，授权项要带 :r / :rw 级别。令牌存进本机凭证库，添加后自动切回当前账号。',
              ),
            ),
      )
    }

    /**
     * The saved-account list: who is stored, which one is in use, and the three
     * actions that matter (switch, rename, delete).
     *
     * Switching is the point of the whole feature, so it is one click and needs no
     * scan — the credential is already on disk. Deleting asks first, because it
     * destroys a token that only another scan can restore.
     */
    function AccountList({ vault, busy, onSwitch, onRename, onRemove, onAdd, onDedupe }) {
      const [renaming, setRenaming] = useState(null)
      const [draft, setDraft] = useState('')

      /**
       * 同一身份出现多条时给一个清理入口。
       *
       * 「同一个 username 两条记录」不是理论问题：粘贴过令牌又扫过码、令牌页改了
       * 名字重导、旧版本按令牌描述当身份，都会留下影子记录。切换时选到哪条不可
       * 预测，而其中一条可能是过期令牌 —— 所以让用户能一眼看到并一键收拾掉。
       */
      const duplicates = useMemo(() => {
        const seen = new Map()
        for (const entry of vault?.accounts ?? []) {
          const key = entry.username ?? entry.nickname ?? null
          if (key === null) continue
          seen.set(key, (seen.get(key) ?? 0) + 1)
        }
        let extra = 0
        for (const count of seen.values()) extra += count - 1
        return extra
      }, [vault?.accounts])

      // 早退放在 hooks 之后：条件 hooks 会让 React 在列表从空变非空时崩掉。
      if (vault === null || vault === undefined) return null
      if (vault.count === 0) return null

      const submitRename = (id) => {
        onRename(id, draft.trim())
        setRenaming(null)
        setDraft('')
      }

      return h(
        'section',
        { className: 'dcnb-card' },
        h(
          'div',
          { className: 'dcnb-row' },
          h('h2', { style: { margin: 0 } }, '已保存的账户'),
          h('span', { className: 'dcnb-spacer' }),
          h('span', { className: 'dcnb-muted', style: { fontSize: 11 } }, `${vault.count} 个`),
          duplicates > 0 && typeof onDedupe === 'function'
            ? h(
                'button',
                {
                  className: 'dcnb-btn',
                  disabled: busy,
                  title: '同一身份有多条记录，切换时选到哪条不可预测',
                  onClick: onDedupe,
                },
                `清理重复（${duplicates}）`,
              )
            : null,
          typeof onAdd === 'function'
            ? h(
                'button',
                { className: 'dcnb-btn', 'data-tone': 'primary', disabled: busy, onClick: onAdd },
                '添加账户',
              )
            : null,
        ),
        vault.issue === null || vault.issue === undefined
          ? null
          : h('p', { className: 'dcnb-muted', style: { margin: '6px 0 0', fontSize: 11 } }, vault.issue),
        h(
          'div',
          { className: 'dcnb-list', style: { marginTop: 10 } },
          vault.accounts.map((entry) => {
            const health = ACCOUNT_HEALTH[entry.health] ?? { label: entry.health, tone: null }
            const who = entry.nickname ?? entry.username ?? entry.description ?? '未命名'
            return h(
              'div',
              { key: entry.id, className: 'dcnb-item', 'data-active': entry.active === true },
              h(
                'div',
                { className: 'dcnb-main' },
                h(
                  'div',
                  { className: 'dcnb-title' },
                  h('span', null, entry.label),
                  entry.active ? h('span', { className: 'dcnb-tag', 'data-tone': 'ok' }, '当前') : null,
                  h('span', { className: 'dcnb-tag', 'data-tone': health.tone ?? undefined }, health.label),
                ),
                h(
                  'div',
                  { className: 'dcnb-muted', style: { fontSize: 11, marginTop: 3 } },
                  [
                    entry.username === null ? null : `@${entry.username}`,
                    entry.username === null || entry.username === who ? null : who,
                    entry.tokenStored ? '有令牌' : '无令牌',
                    entry.sessionStored ? '有会话' : '无会话',
                    entry.lastUsedAt === null ? null : `上次使用 ${new Date(entry.lastUsedAt).toLocaleString()}`,
                  ]
                    .filter(Boolean)
                    .join(' · '),
                ),
                renaming === entry.id
                  ? h(
                      'div',
                      { className: 'dcnb-row', style: { marginTop: 8 } },
                      h('input', {
                        className: 'dcnb-input',
                        placeholder: '给这个账户起个名字',
                        value: draft,
                        maxLength: 48,
                        onChange: (event) => setDraft(event.target.value),
                        onKeyDown: (event) => {
                          if (event.key === 'Enter') submitRename(entry.id)
                          if (event.key === 'Escape') setRenaming(null)
                        },
                      }),
                      h('button', { className: 'dcnb-btn', disabled: busy, onClick: () => submitRename(entry.id) }, '保存'),
                      h('button', {
                        className: 'dcnb-btn',
                        onClick: () => {
                          setRenaming(null)
                          setDraft('')
                        },
                      }, '取消'),
                    )
                  : null,
              ),
              h(
                'div',
                { className: 'dcnb-row' },
                entry.active
                  ? null
                  : h('button', { className: 'dcnb-btn', 'data-tone': 'primary', disabled: busy, onClick: () => onSwitch(entry.id) }, '切换'),
                h(
                  'button',
                  {
                    className: 'dcnb-btn',
                    disabled: busy,
                    onClick: () => {
                      setRenaming(entry.id)
                      setDraft(entry.label)
                    },
                  },
                  '改名',
                ),
                h('button', { className: 'dcnb-btn', 'data-tone': 'danger', disabled: busy, onClick: () => onRemove(entry) }, '删除'),
              ),
            )
          }),
        ),
      )
    }


    /**
     * How each probe is presented: what it means to the person, not the endpoint
     * name. `kind` separates reads from writes so the list can group them, and
     * `summary` turns the raw probe payload into one readable line.
     */
    const CHECK_META = {
      identity: { label: '账号身份', kind: 'read', summary: (v) => (v?.username ? `${v.nickname || v.username}（${v.username}）` : '已登录') },
      repositories: { label: '仓库列表', kind: 'read', summary: (v) => `${v?.total ?? 0} 个仓库${v?.first ? ` · ${v.first}` : ''}` },
      organizations: { label: '组织列表', kind: 'read', summary: (v) => `${v?.count ?? 0} 个组织${(v?.slugs ?? []).length ? ` · ${v.slugs.join('、')}` : ''}` },
      quota: {
        label: '组织额度与用量',
        kind: 'read',
        summary: (v) => (v?.skipped ? '跳过：没有组织' : `${v?.slug ?? ''} · 额度${v?.hasQuota ? '✓' : '✗'} 用量${v?.hasUsage ? '✓' : '✗'}`),
      },
      workspaces: { label: '开发环境列表', kind: 'read', summary: (v) => `${v?.total ?? 0} 个环境` },
      'workspace-control': {
        label: '停止环境',
        kind: 'write',
        summary: (v) => (v?.via === 'build' ? '经仓库级流水线停止（账号级接口不可用）' : '账号级接口可用'),
      },
      'repo-create': { label: '新建仓库', kind: 'write', summary: (v) => (v?.slug ? `探测组织 ${v.slug}` : '组织级接口可用') },
      'repo-delete': { label: '删除仓库', kind: 'write', summary: () => '仓库级接口可用' },
    }

    /**
     * Links returned by an action, shown for copying instead of auto-opened.
     *
     * Starting an environment answers with several different URLs depending on
     * whether it created or reused one: the WebIDE entry, a loading page, the
     * build log. Opening one of them on the user's behalf guesses which they
     * wanted, so every link is listed with a copy button and they choose.
     */
    function LinkList({ title, links, onDismiss, onRefresh, refreshLabel, inline, hint }) {
      const [copied, setCopied] = useState('')
      const rows = (links ?? []).filter((link) => typeof link.url === 'string' && link.url !== '')
      if (rows.length === 0) return null
      const copy = (url) => {
        const done = () => setCopied(url)
        if (navigator.clipboard?.writeText) {
          navigator.clipboard.writeText(url).then(done).catch(done)
        } else {
          // Older or unfocused documents have no async clipboard; a hidden
          // textarea plus execCommand still works there.
          const area = document.createElement('textarea')
          area.value = url
          area.style.position = 'fixed'
          area.style.opacity = '0'
          document.body.appendChild(area)
          area.select()
          try { document.execCommand('copy') } catch { /* nothing else to try */ }
          document.body.removeChild(area)
          done()
        }
      }
      const copyAll = () => copy(rows.map((row) => row.url).join('\n'))
      return h(
        inline === true ? 'div' : 'section',
        inline === true ? { style: { marginTop: 8 } } : { className: 'dcnb-card' },
        h(
          'div',
          { className: 'dcnb-row' },
          h('h2', { style: { margin: 0, fontSize: inline === true ? 12 : undefined } }, title ?? '链接'),
          h('span', { className: 'dcnb-spacer' }),
          onRefresh === undefined
            ? null
            : h('button', { className: 'dcnb-btn', onClick: onRefresh }, refreshLabel ?? '刷新地址'),
          h('button', { className: 'dcnb-btn', onClick: copyAll }, copied === rows.map((row) => row.url).join('\n') ? '已复制全部' : `复制全部 (${rows.length})`),
          onDismiss === undefined ? null : h('button', { className: 'dcnb-btn', onClick: onDismiss }, '关闭'),
        ),
        h(
          'div',
          { className: 'dcnb-list', style: { marginTop: 10 } },
          rows.map((link) =>
            h(
              'div',
              { key: link.label + link.url, className: 'dcnb-item' },
              h(
                'div',
                { className: 'dcnb-main' },
                h(
                  'div',
                  { className: 'dcnb-title' },
                  h('span', null, link.label),
                  link.note ? h('span', { className: 'dcnb-tag' }, link.note) : null,
                ),
                h(
                  'div',
                  { className: 'dcnb-mono', style: { marginTop: 2, wordBreak: 'break-all', userSelect: 'all' } },
                  link.url,
                ),
              ),
              h(
                'div',
                { className: 'dcnb-row' },
                h('button', { className: 'dcnb-btn', onClick: () => copy(link.url) }, copied === link.url ? '已复制' : '复制'),
                // A URI-scheme link (cursor://, vscode://, ssh …) must not be opened in
                // a new tab: the browser hands it to the local client, and target=blank
                // produces a dead tab. Plain https links and non-URL strings get no
                // open button at all when they cannot be followed.
                h(
                  'a',
                  {
                    className: 'dcnb-btn',
                    href: link.url,
                    ...(link.url.startsWith('http') ? { target: '_blank', rel: 'noreferrer noopener' } : {}),
                    style: { textDecoration: 'none' },
                  },
                  link.url.startsWith('http') ? '打开' : '交由本机处理',
                ),
              ),
            ),
          ),
        ),
        hint === undefined || hint === null || hint === ''
          ? null
          : h('p', { className: 'dcnb-muted', style: { margin: '10px 0 0', fontSize: 11, lineHeight: 1.6 } }, hint),
      )
    }

    /** How each link kind is presented. */
    const LINK_LABELS = {
      webide: 'WebIDE',
      codebuddy: 'CodeBuddy Web',
      jump: '跳转页',
      logs: '流水线日志',
      repo: '仓库主页',
      ports: '端口预览',
    }

    /**
     * Normalise links from either source shape.
     *
     * The Host's `workspaces.detail` already returns `{ kind, label, url, note }`
     * covering every entry point — WebIDE, CodeBuddy, the jump page, the log, the
     * repository, and the port-preview template with its ready-made ports. A start
     * result carries only the handful CNB answered with, so both are folded here.
     * @param {{ links?: Array<{kind?: string, label?: string, url: string, note?: string}>, webide?: string, jumpUrl?: string, url?: string, buildLogUrl?: string, repo?: string, sn?: string }} source
     */
    function normaliseLinks(source) {
      if (source === null || source === undefined) return []
      const rows = []
      const bare = (value) => String(value).replace(/\/+$/, '')
      const push = (kind, label, url, note) => {
        if (typeof url !== 'string' || url === '') return
        if (rows.some((row) => bare(row.url) === bare(url))) return
        rows.push({ kind, label, url, ...(note === undefined ? {} : { note }) })
      }
      for (const link of source.links ?? []) {
        push(link.kind ?? 'other', link.label ?? LINK_LABELS[link.kind] ?? '链接', link.url, link.note)
      }
      // A start result has not gone through workspaces.detail, so fill in the rest.
      if ((source.links ?? []).length === 0) {
        push('webide', 'WebIDE', source.webide)
        push('jump', '跳转页', source.jumpUrl)
        if (typeof source.webide !== 'string' || source.webide === '') {
          push('loading', '启动页（环境就绪前）', source.url, source.message ? '构建中' : undefined)
        }
        push('logs', '流水线日志', source.buildLogUrl)
        if (source.repo) push('repo', '仓库主页', `https://cnb.cool/${source.repo}`)
      }
      return rows
    }

    /** One line: how much of the panel actually works. */
    function DoctorSummary({ doctor }) {
      const checks = doctor.checks ?? []
      const ok = checks.filter((check) => check.ok).length
      const failed = checks.filter((check) => !check.ok)
      const reads = checks.filter((check) => CHECK_META[check.name]?.kind !== 'write')
      const writes = checks.filter((check) => CHECK_META[check.name]?.kind === 'write')
      const countOk = (list) => list.filter((check) => check.ok).length
      const keptAlive = checks.filter((check) => check.ok && check.viaSession === true).length
      return h(
        'div',
        { className: 'dcnb-row', style: { gap: 14, marginBottom: 10 } },
        h(
          'span',
          { className: 'dcnb-tag', 'data-tone': failed.length === 0 ? 'ok' : failed.length === checks.length ? 'err' : 'warn' },
          failed.length === 0 ? '全部可用' : `${ok}/${checks.length} 可用`,
        ),
        h('span', { className: 'dcnb-muted' }, `读取 ${countOk(reads)}/${reads.length}`),
        h('span', { className: 'dcnb-muted' }, `写入 ${countOk(writes)}/${writes.length}`),
        // Say plainly that some of it works because of the session, so the numbers
        // are not mistaken for the token being fully privileged.
        keptAlive > 0 ? h('span', { className: 'dcnb-muted' }, `其中 ${keptAlive} 项经登录会话完成`) : null,
        doctor.rejected === true ? h('span', { className: 'dcnb-tag', 'data-tone': 'err' }, '令牌无效') : null,
      )
    }

    /** A probe row: name, verdict, and one readable line — never raw JSON. */
    function DoctorRow({ check }) {
      const meta = CHECK_META[check.name] ?? { label: check.name, kind: 'read', summary: () => '' }
      // A scope refusal is the common failure; show only the scope names, not the
      // whole guidance sentence, which already appears once below the list.
      const scopes = check.missingScopes ?? []
      // Three ways a capability can be available; none of them is a red failure.
      // `viaSession` means the token could not authorize it but the stored session
      // did — which is a success, not a problem to fix.
      const viaSession = check.ok && check.viaSession === true
      const viaBuild = check.ok && check.value?.via === 'build'
      const tone = check.ok ? (viaSession || viaBuild ? 'warn' : 'ok') : scopes.length > 0 ? 'warn' : 'err'
      const verdict = check.ok
        ? viaSession
          ? '经会话可用'
          : viaBuild
            ? '降级可用'
            : '可用'
        : scopes.length > 0
          ? '受限'
          : '失败'
      const detail = check.ok
        ? viaSession
          ? `${meta.summary(check.value ?? {})} · 令牌缺该项权限，已用登录会话完成`
          : meta.summary(check.value ?? {})
        : scopes.length > 0
          ? `缺少 ${scopes.join('、')}`
          : check.error ?? '失败'
      return h(
        'div',
        { className: 'dcnb-item' },
        h(
          'div',
          { className: 'dcnb-main' },
          h(
            'div',
            { className: 'dcnb-title' },
            h('span', null, meta.label),
            h('span', { className: 'dcnb-tag', 'data-tone': tone }, verdict),
          ),
          h('div', { className: 'dcnb-muted', style: { marginTop: 2, wordBreak: 'break-word' } }, detail),
          check.ok && meta.summary(check.value ?? {}).length === 0
            ? h('div', { className: 'dcnb-mono', style: { marginTop: 2 } }, JSON.stringify(check.value))
            : null,
        ),
      )
    }

    /**
     * The whole self-check: a one-line verdict, the probes grouped by read/write,
     * one guidance sentence, and the exact rows to tick when something is missing.
     */
    function DoctorReport({ doctor }) {
      if (doctor.signedIn === false) {
        return h(Banner, { tone: 'error' }, doctor.hint ?? '尚未登录：请先扫码登录，或粘贴一个访问令牌。')
      }
      const checks = doctor.checks ?? []
      const reads = checks.filter((check) => CHECK_META[check.name]?.kind !== 'write')
      const writes = checks.filter((check) => CHECK_META[check.name]?.kind === 'write')
      const group = (title, rows) =>
        rows.length === 0
          ? null
          : h(
              'div',
              { style: { marginTop: 10 } },
              h('div', { className: 'dcnb-muted', style: { fontSize: 11, marginBottom: 4 } }, title),
              h('div', { className: 'dcnb-list' }, rows.map((check) => h(DoctorRow, { key: check.name, check }))),
            )
      return h(
        React.Fragment,
        null,
        h(DoctorSummary, { doctor }),
        group('读取', reads),
        group('写入', writes),
        doctor.hint === null || doctor.hint === undefined ? null : h(Banner, { tone: doctor.healthy ? 'ok' : 'error' }, doctor.hint),
        (doctor.grants ?? []).length === 0
          ? null
          : h(
              'div',
              { style: { marginTop: 10 } },
              h('div', { className: 'dcnb-muted', style: { fontSize: 11, marginBottom: 4 } }, '去 CNB 令牌页勾选：'),
              (doctor.grants ?? []).map((grant) =>
                h(
                  'div',
                  { key: grant.scope, className: 'dcnb-row', style: { padding: '3px 0' } },
                  h('span', { className: 'dcnb-tag' }, grant.label),
                  h('span', { className: 'dcnb-muted', style: { flex: 1, minWidth: 120 } }, grant.meaning ?? grant.scope),
                  h(
                    'a',
                    { className: 'dcnb-btn', href: grant.url, target: '_blank', rel: 'noreferrer noopener', style: { textDecoration: 'none' } },
                    '打开令牌页',
                  ),
                ),
              ),
            ),
      )
    }

    // ------------------------------------------------------------------- tabs

    function AccountTab({ status, onRefresh }) {
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)
      const [attempt, setAttempt] = useState(status?.pending ?? null)
      const [message, setMessage] = useState(null)
      const [tokenValue, setTokenValue] = useState('')
      const [doctor, setDoctor] = useState(null)
      const [doctorBusy, setDoctorBusy] = useState(false)
      /** 「添加账户」面板是否展开，以及展开那一刻的当前账号（添加完要切回它）。 */
      const [adding, setAdding] = useState(false)
      const restoreTo = useRef(null)
      const timer = useRef(null)
      // 票被服务端判死时的自动换票次数上限。只换一次：连着被判死说明问题不在
      // 「这一张二维码」，继续自动重试只会把真正的原因刷掉。
      const autoTicket = useRef(0)

      const stopPolling = useCallback(() => {
        if (timer.current !== null) {
          clearTimeout(timer.current)
          timer.current = null
        }
      }, [])

      useEffect(() => () => stopPolling(), [stopPolling])

      const poll = useCallback(async () => {
        try {
          const result = await callApi('login.poll', {})
          if (result.state === 'confirmed') {
            stopPolling()
            setAttempt(null)
            const who = result.login?.user?.nickname ?? result.login?.user?.username ?? 'CNB 账号'
            const check = result.verification
            if (check !== null && check !== undefined && !check.ok) {
              // Every profile was tried and none produced a usable token. Say that,
              // and say what was asked for, so this reads as a platform-side limit
              // rather than a silent success.
              // The scan itself worked and the session is kept, so this is not a
              // dead end: say what failed (the minted token), what still works (the
              // session), and the one action that fixes it.
              const attempts = (result.tried ?? []).map((entry) => entry.profile).join(' → ')
              const reasons = (result.tried ?? [])
                .filter((entry) => entry.error)
                .map((entry) => `${entry.profile}: ${entry.error}`)
                .slice(0, 2)
              setError(
                `扫码成功（${who}），登录会话已保存，但自动签发的访问令牌都用不了（试过 ${attempts || '全权限'}）。` +
                  (reasons.length > 0 ? `失败原因：${reasons.join('；')}。` : '') +
                  '会话本身可用：面板里的读取操作会直接走会话。' +
                  '要彻底解决，去 cnb.cool/profile/token 手动创建一个令牌再粘贴进来，或在令牌页确认这个账号的角色。',
              )
            } else {
              const profile = result.login?.scopeProfile
              const label = profile === 'full' ? '全权限' : profile === 'plugin' ? '插件所需权限' : profile ? '最小权限' : '权限'
              setMessage(`已登录：${who}，已取得${label}令牌，自检通过`)
            }
            onRefresh()
          } else if (result.state === 'expired') {
            stopPolling()
            setAttempt(null)
            setError('二维码已失效，请重新生成')
          } else if (result.state === 'invalid') {
            // 票被 CNB 判死（400 / errcode 3）。这一张二维码已经没有任何价值，
            // 所以这里不摆英文报错让人自己点按钮 —— 直接换一张，并说明为什么。
            stopPolling()
            setAttempt(null)
            setError(result.detail?.hint ?? '这张二维码的状态已失效，正在重新生成…')
            if (autoTicket.current < 1) {
              autoTicket.current += 1
              setMessage('正在换一张新的二维码…')
              callApi('login.begin', {})
                .then((view) => {
                  setAttempt(view)
                  setError(null)
                  stopPolling()
                  timer.current = setTimeout(poll, 1500)
                })
                .catch((againError) => setError(againError.message))
            }
          } else {
            timer.current = setTimeout(poll, 2000)
          }
        } catch (pollError) {
          stopPolling()
          setError(pollError.message)
        }
      }, [onRefresh, stopPolling])

      const begin = useCallback(async () => {
        setError(null)
        setMessage(null)
        autoTicket.current = 0
        setBusy(true)
        try {
          const view = await callApi('login.begin', {})
          setAttempt(view)
          stopPolling()
          timer.current = setTimeout(poll, 1500)
        } catch (beginError) {
          setError(beginError.message)
        } finally {
          setBusy(false)
        }
      }, [poll, stopPolling])

      const logout = useCallback(async () => {
        setBusy(true)
        setError(null)
        try {
          stopPolling()
          setAttempt(null)
          const result = await callApi('login.logout', {})
          // With a vault the remaining accounts are still there, so say what survived
          // instead of a flat "已退出登录" that implies everything is gone.
          const kept = result?.logout?.kept ?? 0
          setMessage(kept > 0 ? `已退出当前账号，另有 ${kept} 个账号仍保存在列表里` : '已退出登录，本地令牌已清除')
          onRefresh()
        } catch (logoutError) {
          setError(logoutError.message)
        } finally {
          setBusy(false)
        }
      }, [onRefresh, stopPolling])

      const runDoctor = useCallback(async () => {
        setDoctorBusy(true)
        setError(null)
        try {
          setDoctor({ ...(await callApi('token.doctor', {})), ranAt: Date.now() })
        } catch (doctorError) {
          setError(doctorError.message)
        } finally {
          setDoctorBusy(false)
        }
      }, [])

      const importToken = useCallback(async () => {
        if (tokenValue.trim() === '') return
        setBusy(true)
        setError(null)
        try {
          const result = await callApi('login.importToken', { token: tokenValue.trim() })
          setTokenValue('')
          setMessage(`已导入令牌：${result.login?.user?.nickname ?? result.login?.user?.username ?? 'CNB 账号'}`)
          onRefresh()
        } catch (importError) {
          setError(importError.message)
        } finally {
          setBusy(false)
        }
      }, [onRefresh, tokenValue])

      /** Switch the active credential to another saved account; no scan involved. */
      const switchAccount = useCallback(async (id) => {
        setBusy(true)
        setError(null)
        setMessage(null)
        try {
          const result = await callApi('accounts.switch', { id })
          const who = result.status?.user?.nickname ?? result.status?.user?.username ?? result.label ?? '账户'
          if (result.healed !== null && result.healed !== undefined && !result.healed.ok) {
            // The switch itself succeeded; only the automatic repair failed. Say both,
            // because "已切换" over a dead token would be a half-truth.
            setError(`已切换到 ${who}，但自动重签失败：${result.healed.reason ?? '原因未知'}。该账户可能需要重新扫码。`)
          } else {
            setMessage(`已切换到 ${who}`)
          }
          onRefresh()
        } catch (switchError) {
          setError(switchError.message)
        } finally {
          setBusy(false)
        }
      }, [onRefresh])

      const renameAccount = useCallback(async (id, label) => {
        setBusy(true)
        setError(null)
        try {
          await callApi('accounts.rename', { id, label })
          setMessage(label === '' ? '已恢复默认名称' : `已改名为 ${label}`)
          onRefresh()
        } catch (renameError) {
          setError(renameError.message)
        } finally {
          setBusy(false)
        }
      }, [onRefresh])

      const removeAccount = useCallback(async (entry) => {
        if (!window.confirm(`从本机删除账户「${entry.label}」？删除后要恢复它必须重新扫码登录。`)) return
        setBusy(true)
        setError(null)
        try {
          const result = await callApi('accounts.remove', { id: entry.id })
          const next = (result.vault?.accounts ?? []).find((row) => row.id === result.switchedTo)
          setMessage(
            result.switchedTo === null
              ? `已删除「${entry.label}」，没有其它账户了`
              : `已删除「${entry.label}」，并切换到${next === undefined ? '下一个账户' : `「${next.label}」`}`,
          )
          onRefresh()
        } catch (removeError) {
          setError(removeError.message)
        } finally {
          setBusy(false)
        }
      }, [onRefresh])

      /**
       * 展开「添加账户」。
       *
       * 展开时记下当前账号：扫码/粘贴会把新账号写成当前账号（登录流程本来如此），
       * 而「往列表里再加一个」不该把用户正在看的仓库换成别人的。加完由
       * AddAccountPanel 按这个 id 切回来。
       */
      const openAdd = useCallback(() => {
        restoreTo.current = status?.vault?.activeId ?? null
        setAdding(true)
        setError(null)
        setMessage(null)
      }, [status])

      /** 一键清掉同身份的多余记录；保留下谁由 host 按「当前 > 健康 > 最近」决定。 */
      const dedupe = useCallback(async () => {
        setBusy(true)
        setError(null)
        setMessage(null)
        try {
          const result = await callApi('accounts.dedupe', {})
          const count = (result.removed ?? []).length
          setMessage(count === 0 ? '没有可清理的重复记录' : `已清理 ${count} 条重复记录，剩 ${result.kept} 个账户`)
          onRefresh()
        } catch (dedupeError) {
          setError(dedupeError.message)
        } finally {
          setBusy(false)
        }
      }, [onRefresh])

      const finishAdd = useCallback(
        (text) => {
          setAdding(false)
          setMessage(text)
          onRefresh()
        },
        [onRefresh],
      )

      const user = status?.user
      const account = status?.account

      return h(
        React.Fragment,
        null,
        error === null ? null : h(Banner, null, error),
        message === null ? null : h(Banner, { tone: 'ok' }, message),
        h(
          Card,
          { title: '账号' },
          status?.loggedIn
            ? h(
                React.Fragment,
                null,
                h(
                  'dl',
                  { className: 'dcnb-kv' },
                  h('dt', null, '昵称'),
                  h('dd', null, user?.nickname || user?.username || '（未取得）'),
                  h('dt', null, '用户名'),
                  h('dd', { className: 'dcnb-mono' }, user?.username ?? '—'),
                  h('dt', null, '登录时间'),
                  h('dd', null, account?.loginAt === null || account?.loginAt === undefined ? '—' : new Date(account.loginAt).toLocaleString()),
                  h('dt', null, '令牌名称'),
                  h('dd', { className: 'dcnb-mono' }, account?.tokenName ?? '—'),
                  h('dt', null, '令牌过期'),
                  h('dd', null, account?.expiredAt ? new Date(account.expiredAt).toLocaleString() : '长期有效'),
                  h('dt', null, '登录 Cookie'),
                  h('dd', null, cookieSummary(status?.cookie)),
                  /*
                   * 这一行原来写「令牌失效会自动重签」，把两件事混成一件。
                   *
                   * 能自动重签的是**访问令牌**（bearer），靠的是已存的 Cookie 会话；
                   * Cookie 会话本身不会被续期 —— 它在扫码那一刻由 CNB 定死有效期，
                   * 到期只能重新扫码。这两句必须分开说，否则「自动续签」会让人以为
                   * 永远不用再扫码。
                   */
                  h('dt', null, '自动续签'),
                  h(
                    'dd',
                    null,
                    status?.sessionStored
                      ? '令牌：可自动重签（失效或被吊销时用已存会话换一张新令牌，无需扫码）'
                      : '令牌：不可自动重签（没有可用会话，失效后需重新扫码）',
                  ),
                  h('dt', null, '会话续期'),
                  h(
                    'dd',
                    null,
                    status?.sessionStored
                      ? 'Cookie：不自动续期。有效期在扫码时由 CNB 定死，到期必须重新扫码'
                      : 'Cookie：无（未保存会话）',
                  ),
                ),
                h(
                  'div',
                  { className: 'dcnb-row', style: { marginTop: 12 } },
                  h('button', { className: 'dcnb-btn', onClick: onRefresh, disabled: busy }, '刷新'),
                  h('button', { className: 'dcnb-btn', 'data-tone': 'danger', onClick: logout, disabled: busy }, '退出登录'),
                ),
              )
            : h(LoginPanel, { status, busy, attempt, error, onBegin: begin }),
        ),
        // The saved accounts sit directly under the active one: switching is the
        // action this whole section exists for, so it must not be buried.
        h(AccountList, {
          vault: status?.vault,
          busy,
          onSwitch: switchAccount,
          onRename: renameAccount,
          onRemove: removeAccount,
          onAdd: openAdd,
          onDedupe: dedupe,
        }),
        adding
          ? h(AddAccountPanel, {
              status,
              restoreTo: restoreTo.current,
              onDone: finishAdd,
              onCancel: () => setAdding(false),
            })
          : null,
        status?.health === 'session-only'
          ? h(
              Banner,
              { tone: 'ok' },
              '当前是「仅会话」登录：自动签发的令牌没通过验证，但扫码会话有效，读取操作可直接用。' +
                '需要写权限时，在 cnb.cool/profile/token 手动创建一个令牌并粘贴到下面。',
            )
          : null,
        status?.health === 'no-permission'
          ? h(
              Banner,
              { tone: 'error' },
              `已保存令牌，但 CNB 判定它没有任何权限${status.healthDetail ? `：${status.healthDetail}` : ''}。` +
                '常见原因是令牌按不带级别的授权项创建（CNB 会丢弃这种授权）。点下面的「重新扫码」拿到全权限令牌。',
            )
          : null,
        status?.loggedIn
          ? h(
              Card,
              {
                title: '令牌自检',
                extra: h(
                  'div',
                  { className: 'dcnb-row', style: { gap: 10 } },
                  doctor === null
                    ? null
                    : h('span', { className: 'dcnb-muted', style: { fontSize: 11 } }, `上次检测 ${new Date(doctor.ranAt ?? Date.now()).toLocaleTimeString()}`),
                  h(
                    'button',
                    { className: 'dcnb-btn', disabled: doctorBusy, onClick: runDoctor },
                    doctorBusy ? '检测中…' : doctor === null ? '开始检测' : '重新检测',
                  ),
                ),
              },
              doctor === null
                ? h('p', { className: 'dcnb-muted', style: { margin: 0 } }, `逐个探测面板用到的 ${Object.keys(CHECK_META).length} 个接口（读 5 项、写 3 项），指出缺哪个权限项。`)
                : h(DoctorReport, { doctor }),
            )
          : null,
        h(
          Card,
          { title: '已有访问令牌？' },
          h(
            'div',
            { className: 'dcnb-login' },
            h(
              'div',
              { className: 'dcnb-row', style: { width: '100%' } },
              h('input', {
                className: 'dcnb-input',
                type: 'password',
                placeholder: '粘贴 CNB 访问令牌',
                value: tokenValue,
                onChange: (event) => setTokenValue(event.target.value),
              }),
              h('button', { className: 'dcnb-btn', onClick: importToken, disabled: busy || tokenValue.trim() === '' }, '导入'),
            ),
            h(
              'p',
              { className: 'dcnb-muted', style: { margin: 0, fontSize: 11, lineHeight: 1.6 } },
              '在 cnb.cool/profile/token 创建。令牌存入 dsh 凭证库，不会写进 cordis.patch.yml。',
            ),
          ),
        ),
      )
    }

    function ReposTab({ status, ui, updateUi }) {
      const persisted = (ui && ui.repos) || {}
      const [query, setQuery] = useState(typeof persisted.query === 'string' ? persisted.query : '')
      const persistRepos = useCallback((patch) => { if (typeof updateUi === 'function') updateUi('repos', patch) }, [updateUi])
      useEffect(() => { persistRepos({ query }) }, [query, persistRepos])
      const [draft, setDraft] = useState({ slug: '', name: '', visibility: 'private', description: '' })
      /** 「新建仓库」折叠面板是否展开。默认收起 —— 见顶部操作条的注释。 */
      const [creating, setCreating] = useState(false)
      /**
       * 「自动清理」折叠面板是否展开。
       *
       * 它原来是页面底部一张常驻大卡：解释文案四段 + 两个输入框 + 两个开关 +
       * 一张状态表 + 一段 crontab 说明，占掉整屏。但它是**低频配置**，正常使用时
       * 唯一会碰的是「现在跑一轮」。所以照「新建仓库」的样子收起来：平时只是操作条
       * 上一个按钮，要用时展开，用完收起。
       */
      const [cleaning, setCleaning] = useState(false)
      const [actionError, setActionError] = useState(null)
      const [actionMessage, setActionMessage] = useState(null)
      const [busy, setBusy] = useState(false)
      const [links, setLinks] = useState(null)
      /**
       * 制品仓库列表。null 表示「还没查过」，与「查过但为空」要分开 ——
       * 前者该显示引导语，后者该显示「这个组织还没有制品仓库」。
       */
      const [catalog, setCatalog] = useState(null)
      /** 「新建制品库」面板是否展开。与「新建仓库」互斥，见操作条上的按钮。 */
      const [creatingRegistry, setCreatingRegistry] = useState(false)
      /** 制品库创建表单：名字 / 类型 / 可见性。 */
      const [regDraft, setRegDraft] = useState({ name: '', kind: 'maven', visibility: 'private' })
      /**
       * 批量删除的勾选集合。
       *
       * 用对象而不是 Set：React 的 `useState` 只有引用变了才重渲染，而 Set 的
       * 原地 add/delete 改的是同一个引用 —— 勾了但界面不动，是最难查的一类 bug。
       */
      const [selected, setSelected] = useState({})
      const [bulk, setBulk] = useState(null)
      const repos = useApiState(() => callApi('repos.list', {}), [])
      const groups = useApiState(() => callApi('usage.list', {}), [])
      const cleanup = useApiState(() => callApi('cleanup.status', {}), [])

      const items = useMemo(() => {
        const all = repos.data?.items ?? []
        const needle = query.trim().toLowerCase()
        return needle === '' ? all : all.filter((repo) => String(repo.slug).toLowerCase().includes(needle))
      }, [repos.data, query])

      /** 当前可见（过滤后）里哪些被勾上了 —— 全选按钮只作用于可见范围。 */
      const selectedVisible = useMemo(
        () => items.filter((repo) => selected[repo.slug] === true).map((repo) => repo.slug),
        [items, selected],
      )
      const allVisibleSelected = items.length > 0 && selectedVisible.length === items.length

      const toggle = useCallback((slug) => {
        setSelected((current) => {
          const next = { ...current }
          if (next[slug] === true) delete next[slug]
          else next[slug] = true
          return next
        })
      }, [])

      const toggleAll = useCallback(() => {
        setSelected((current) => {
          if (allVisibleSelected) {
            const next = { ...current }
            for (const repo of items) delete next[repo.slug]
            return next
          }
          const next = { ...current }
          for (const repo of items) next[repo.slug] = true
          return next
        })
      }, [allVisibleSelected, items])

      const act = useCallback(
        async (label, fn) => {
          setBusy(true)
          setActionError(null)
          setActionMessage(null)
          try {
            const result = await fn()
            setActionMessage(`${label}成功${result?.slug ? `：${result.slug}` : ''}`)
            repos.reload()
          } catch (error) {
            setActionError(error.message)
          } finally {
            setBusy(false)
          }
        },
        [repos],
      )

      /**
       * 批量删除：先预演，再确认。
       *
       * 「预览」和「真删」调的是同一个后端操作（`cleanup.delete`），区别只有
       * `confirm` —— 所以预览里显示的清单一定就是真删时的清单，不会出现
       * 「预览说删 3 个、实际删了 5 个」这种分叉。
       */
      const runBulk = useCallback(
        async (confirmed) => {
          setBusy(true)
          setActionError(null)
          setActionMessage(null)
          try {
            const outcome = await callApi('cleanup.delete', {
              repos: selectedVisible,
              ...(confirmed ? { confirm: true } : {}),
            })
            setBulk(outcome)
            if (outcome.deleted?.length > 0) {
              setSelected({})
              repos.reload()
              setActionMessage(`已删除 ${outcome.deleted.length} 个仓库`)
            }
            if (outcome.failed?.length > 0) {
              setActionError(`${outcome.failed.length} 个没删掉：${outcome.failed.map((row) => row.repo).join('、')}。${outcome.hint ?? ''}`)
            } else if (!confirmed) {
              setActionMessage(`预演：会删除 ${outcome.planned?.length ?? 0} 个仓库，确认后再点「确认删除」`)
            }
          } catch (error) {
            setActionError(error.message)
          } finally {
            setBusy(false)
          }
        },
        [repos, selectedVisible],
      )

      const saveCleanup = useCallback(
        async (patch) => {
          setBusy(true)
          setActionError(null)
          setActionMessage(null)
          try {
            const result = await callApi('cleanup.settings', patch)
            setActionMessage(result.settings.enabled
              ? `自动清理已开启：每 ${result.settings.intervalMinutes} 分钟检查一次`
              : '自动清理已关闭')
            cleanup.reload()
          } catch (error) {
            setActionError(error.message)
          } finally {
            setBusy(false)
          }
        },
        [cleanup],
      )

      const runCycle = useCallback(async () => {
        setBusy(true)
        setActionError(null)
        setActionMessage(null)
        try {
          const outcome = await callApi('cleanup.cycle', {})
          setBulk({
            dryRun: outcome.dryRun,
            planned: (outcome.plan?.candidates ?? []).map((row) => row.repo),
            deleted: outcome.deleted ?? [],
            failed: outcome.failed ?? [],
            skipped: outcome.skipped ?? [],
            environments: outcome.environments ?? null,
          })
          const envNote = outcome.environments === null || outcome.environments === undefined
            ? ''
            : `，环境记录 ${outcome.environments.deleted?.length ?? 0} 条`
          setActionMessage(outcome.disabled
            ? `仓库自动清理未开启，这一轮只清了环境记录${envNote}`
            : `这一轮删除 ${outcome.deleted?.length ?? 0} 个仓库${envNote}`)
          repos.reload()
          cleanup.reload()
        } catch (error) {
          setActionError(error.message)
        } finally {
          setBusy(false)
        }
      }, [cleanup, repos])

      if (!status?.loggedIn) return h(Banner, { tone: 'error' }, '请先在「账号」页扫码登录 CNB')

      const settings = cleanup.data?.settings ?? null
      const protectedRepos = cleanup.data?.protectedRepos ?? []

      return h(
        React.Fragment,
        null,
        /**
         * 顶部操作条：高频动作固定在这一行。
         *
         * 早先「新建仓库」是页面最底一张卡，前面挡着「我的仓库」长列表（23 个
         * 仓库时得滚很久）和「自动清理」—— 想建个仓库要先划过全部内容。
         * 新建是操作，列表是浏览，两者不该串成一条长滚动。
         *
         * 所以：操作条常驻顶部（新建 / 刷新），表单默认收起、点按钮展开，
         * 列表居中，清理这类低频杂项留在底部。
         */
        h(
          'div',
          { className: 'dcnb-row', style: { marginBottom: 10, gap: 8 } },
          h(
            'button',
            {
              className: 'dcnb-btn',
              'data-tone': 'primary',
              'data-open': creating ? 'true' : undefined,
              style: { border: 'none', outline: 'none', boxShadow: 'none' },
              onClick: () => {
                setCreating((open) => !open)
                // 两个「建东西」的面板互斥：同时铺开两张表单只会让人犹豫填哪张。
                setCreatingRegistry(false)
              },
            },
            creating ? '收起新建' : '新建仓库',
          ),
          /**
           * 「新建制品库」与「新建仓库」**并排且各自独立**。
           *
           * 两者是不同层级的东西：仓库属于代码，制品库属于组织级的语言包存储
           * （maven / npm / pypi … 9 种）。早先把它塞在「新建仓库」的展开面板
           * 最下面，用户得先展开一个不相干的面板才能找到它。
           *
           * 交互与「新建仓库」完全一致：点一下展开、再点收起，同一时刻只可能
           * 有一个面板展开（点其中一个会收起另一个）—— 两个都是「建东西」，
           * 同时铺开两张表单只会让人犹豫填哪张。
           */
          h(
            'button',
            {
              className: 'dcnb-btn',
              'data-tone': 'primary',
              'data-open': creatingRegistry ? 'true' : undefined,
              style: { border: 'none', outline: 'none', boxShadow: 'none' },
              onClick: () => {
                setCreatingRegistry((open) => !open)
                setCreating(false)
              },
            },
            creatingRegistry ? '收起制品库' : '新建制品库',
          ),
          // 与「新建仓库」并排、同一套展开/收起语义：两个都是操作，不是浏览内容。
          h(
            'button',
            {
              className: 'dcnb-btn',
              'data-tone': 'primary',
              'data-open': cleaning ? 'true' : undefined,
              style: { border: 'none', outline: 'none', boxShadow: 'none' },
              onClick: () => setCleaning((open) => !open),
            },
            cleaning ? '收起清理' : '自动清理',
          ),
          /** 「刷新」放在列表上方的过滤行（搜索框右侧），与作用对象放在一起。 */
          h('span', { className: 'dcnb-spacer' }),
        ),
        actionError === null ? null : h(Banner, null, actionError),
        actionMessage === null ? null : h(Banner, { tone: 'ok' }, actionMessage),
        links === null
          ? null
          : h(LinkList, {
              title: links.title,
              links: links.rows,
              onDismiss: () => setLinks(null),
              refreshLabel: links.starting ? '刷新地址（环境就绪后）' : '刷新地址',
              onRefresh:
                links.sn === null || links.sn === undefined
                  ? undefined
                  : async () => {
                      const detail = await callApi('workspaces.detail', { repo: links.repo, sn: links.sn }).catch(() => null)
                      const resolved = normaliseLinks(detail ?? {})
                      setLinks({ ...links, rows: resolved, starting: typeof detail?.detail?.webide !== 'string' })
                    },
            }),
        creating ? h(
          Card,
          { title: '新建仓库' },
          h(
            'div',
            { className: 'dcnb-grid' },
            h(ComboBox, {
              value: draft.slug,
              onChange: (next) => setDraft({ ...draft, slug: next }),
              placeholder: '选择组织',
              options: (groups.data?.groups ?? []).map((group) => ({
                value: group.slug,
                label: group.slug,
                hint: group.name !== undefined && group.name !== group.slug ? group.name : undefined,
              })),
              emptyLabel: '没有可用的组织',
            }),
            h('input', {
              className: 'dcnb-input',
              placeholder: '仓库名',
              value: draft.name,
              onChange: (event) => setDraft({ ...draft, name: event.target.value }),
            }),
            h(
              'select',
              {
                className: 'dcnb-select',
                value: draft.visibility,
                onChange: (event) => setDraft({ ...draft, visibility: event.target.value }),
              },
              h('option', { value: 'private' }, '私有'),
              h('option', { value: 'public' }, '公开'),
              h('option', { value: 'secret' }, '密钥仓库'),
            ),
          ),
          h('input', {
            className: 'dcnb-input',
            style: { marginTop: 8, width: '100%' },
            placeholder: '仓库描述（可选）',
            value: draft.description,
            onChange: (event) => setDraft({ ...draft, description: event.target.value }),
          }),
          h(
            'div',
            { className: 'dcnb-row', style: { marginTop: 10 } },
            h(
              'button',
              {
                className: 'dcnb-btn',
                'data-tone': 'primary',
                disabled: busy || draft.slug.trim() === '' || draft.name.trim() === '',
                onClick: () =>
                  act('创建仓库', async () => {
                    const result = await callApi('repos.create', draft)
                    setDraft({ slug: draft.slug, name: '', visibility: 'private', description: '' })
                    return result
                  }),
              },
              '创建',
            ),
          ),
        ) : null,
        /**
         * 新建制品库：独立面板，与「新建仓库」同一套展开/收起语义。
         *
         * 制品库是组织级资源（maven / npm / pypi … 9 种），和代码仓库不在一层，
         * 所以表单也分开 —— 同时只会展开一个。
         *
         * 创建走 Web 会话（Cookie + csrftoken）打 `POST /{slug}/-/registries`：
         * OpenAPI 里没有这个端点，用 token 打同一路径只会 404。
         */
        creatingRegistry === false
          ? null
          : h(
            Card,
            { title: '新建制品库' },
            h(
              'div',
              { className: 'dcnb-row', style: { gap: 8, marginBottom: 8 } },
              h(ComboBox, {
                value: draft.slug,
                onChange: (next) => setDraft({ ...draft, slug: next }),
                placeholder: '选择组织',
                options: (groups.data?.groups ?? []).map((group) => ({
                  value: group.slug,
                  label: group.slug,
                  hint: group.name !== undefined && group.name !== group.slug ? group.name : undefined,
                })),
                emptyLabel: '没有可用的组织',
              }),
              h('input', {
                className: 'dcnb-input',
                placeholder: '制品库名（如 my-maven）',
                value: regDraft.name,
                onChange: (event) => setRegDraft({ ...regDraft, name: event.target.value }),
                style: { flex: '1 1 auto', minWidth: 0 },
              }),
            ),
            /**
             * 9 种类型，取自 CNB 前端的 ArtifactoryType 枚举（`commons.js` 里
             * `rVk` 的 9 个键）。docker / helm 不在这里：它们在 CNB 里属于
             * 仓库自带的镜像空间，不是可单独创建的制品库。
             */
            h(
              'div',
              { className: 'dcnb-row', style: { gap: 8, marginBottom: 8 } },
              h(
                'select',
                {
                  className: 'dcnb-select',
                  value: regDraft.kind,
                  onChange: (event) => setRegDraft({ ...regDraft, kind: event.target.value }),
                },
                h('option', { value: 'maven' }, 'maven（Java）'),
                h('option', { value: 'npm' }, 'npm（Node）'),
                h('option', { value: 'pypi' }, 'pypi（Python）'),
                h('option', { value: 'nuget' }, 'nuget（.NET）'),
                h('option', { value: 'ohpm' }, 'ohpm（鸿蒙）'),
                h('option', { value: 'composer' }, 'composer（PHP）'),
                h('option', { value: 'cargo' }, 'cargo（Rust）'),
                h('option', { value: 'conan' }, 'conan（C/C++）'),
                h('option', { value: 'generic' }, 'generic（通用）'),
              ),
              h(
                'select',
                {
                  className: 'dcnb-select',
                  value: regDraft.visibility,
                  onChange: (event) => setRegDraft({ ...regDraft, visibility: event.target.value }),
                },
                h('option', { value: 'private' }, '私有'),
                h('option', { value: 'public' }, '公开'),
              ),
            ),
            h(
              'div',
              { className: 'dcnb-row', style: { gap: 8 } },
              h(
                'button',
                {
                  className: 'dcnb-btn',
                  'data-tone': 'primary',
                  disabled: busy || draft.slug.trim() === '' || regDraft.name.trim() === '',
                  onClick: () =>
                    act('创建制品库', async () => {
                      const made = await callApi('registries.create', {
                        slug: draft.slug.trim(),
                        name: regDraft.name.trim(),
                        kind: regDraft.kind,
                        visibility: regDraft.visibility,
                      })
                      setRegDraft({ ...regDraft, name: '' })
                      const fresh = await callApi('registries.list', { slug: draft.slug.trim() }).catch(() => null)
                      if (fresh !== null) setCatalog(fresh)
                      return `已创建 ${made.name}（${regDraft.kind}）`
                    }),
                },
                '创建',
              ),
              h(
                'button',
                {
                  className: 'dcnb-btn',
                  disabled: busy || draft.slug.trim() === '',
                  onClick: () =>
                    act('读取制品库', async () => {
                      const found = await callApi('registries.list', { slug: draft.slug.trim() })
                      setCatalog(found)
                      return `制品库 ${found.total} 个`
                    }),
                },
                '刷新',
              ),
            ),
            catalog === null
              ? h('div', { className: 'dcnb-muted', style: { fontSize: 11.5, marginTop: 8 } },
                  '点「刷新」查看该组织已有的制品库')
              : h(
                  'div',
                  { className: 'dcnb-list', style: { marginTop: 8 } },
                  (catalog.items ?? []).length === 0
                    ? h('div', { className: 'dcnb-muted', style: { fontSize: 11.5 } }, '这个组织还没有制品库')
                    : catalog.items.map((entry) =>
                        /**
                         * 制品库列表行：**纯文字**，不用 `dcnb-tag` 那种胶囊底。
                         *
                         * 胶囊在无��框/轻量的列表里太抢眼，看起来像给每条贴了张标签。
                         * 这里拆成三列纯文字，靠字重与颜色深浅分层：库名等宽稍重，
                         * 类型与可见性用次要色。悬停时浮一层淡底色（与仓库列表一致）。
                         */
                        h(
                          'div',
                          { key: entry.id ?? entry.name, className: 'dcnb-regrow' },
                          h('span', { className: 'dcnb-regrow-name' }, entry.name),
                          h('span', { className: 'dcnb-regrow-meta' }, entry.kind ?? 'registry'),
                          h('span', { className: 'dcnb-regrow-meta' }, entry.visibility_level ?? ''),
                        ),
                      ),
                ),
          ),
        // 只有展开时才占版面：和「新建仓库」一致，操作条上的按钮是唯一入口。
        cleaning === false
          ? null
          : h(
            Card,
            {
              title: '接入仓库自动清理',
              extra: h(
                'div',
                { className: 'dcnb-row', style: { gap: 8 } },
                h('button', { className: 'dcnb-btn', onClick: cleanup.reload }, '刷新'),
                h('button', { className: 'dcnb-btn', onClick: () => setCleaning(false) }, '收起'),
              ),
            },
            h(
              'p',
              { className: 'dcnb-muted', style: { margin: '0 0 10px', lineHeight: 1.7 } },
              '「一键接入模型到 dsh」每跑一次就建一个新仓库。这一块把不用的那些自动收掉。',
              h('br'),
              h('b', null, '只清本插件建的云网关仓库'), '（名字像 ',
              h('code', { className: 'dcnb-mono' }, 'dsh-gateway-…'),
              ' 或描述带插件标记）；你自建的仓库永远不会被自动删 —— 要删请到上面手动勾选。',
              h('br'),
              h('b', null, '环境还开着的仓库一律不动'), '，关掉之后才进入清理范围。这条没有开关。',
              h('br'),
              '默认', h('b', null, '关闭'), '：删除不可逆，装个插件不该替人做这个决定。',
              settings?.enabled === true && cleanup.data?.timer === null
                ? h('span', { style: { color: 'var(--dsw-alias-state-warn-primary)' } }, ' 设置里是开启的，但本进程内定时器没跑起来 —— 重启后会自动恢复。')
                : null,
            ),
            /**
             * 三种状态必须分开显示，不能都用「读取设置…」。
             *
             * 之前这里是 `settings === null ? Spinner : ...`：请求**失败**时
             * `cleanup.data` 也是 null，于是界面永远停在「读取设置…」，把一次
             * 明确的错误伪装成「还在加载」。用户唯一的线索是它一直不动。
             *
             * 实测踩过：宿主返回里带了不可序列化的对象，路由在写响应前断开，
             * 浏览器得到 Empty reply，面板就卡在这里 —— 排查时完全没有信息。
             */
            cleanup.status === 'error'
              ? h(Banner, null, `读取清理设置失败：${cleanup.error ?? '未知原因'}。点「刷新」重试；若一直失败，检查 dsh 日志里 /dsh-cnb/api/cleanup.status 的报错。`)
              : settings === null
                ? h(Spinner, { label: '读取设置…' })
                : h(
                  React.Fragment,
                  null,
                  h(
                    'div',
                    { className: 'dcnb-grid', style: { marginBottom: 10 } },
                    /*
                     * 这里原来有一个「清理范围」下拉（网关仓库 / 前缀 / 全部）。
                     * 去掉了：自动清理只该收回它自己建出来的东西，把范围做成选项
                     * 等于允许它去删用户的仓库。范围不是配置项，是这条功能的定义。
                     */
                    h('label', { className: 'dcnb-muted' }, '多久没活动算不用了（小时）', h('br'),
                      h('input', {
                        className: 'dcnb-input',
                        value: String(settings.maxAgeHours),
                        disabled: busy,
                        style: { width: '100%' },
                        onChange: (event) => {
                          const hours = Number(event.target.value)
                          if (Number.isFinite(hours) && hours >= 1) saveCleanup({ ...settings, maxAgeHours: hours })
                        },
                      })),
                    h('label', { className: 'dcnb-muted' }, '检查间隔（分钟）', h('br'),
                      h('input', {
                        className: 'dcnb-input',
                        value: String(settings.intervalMinutes),
                        disabled: busy,
                        style: { width: '100%' },
                        onChange: (event) => {
                          const minutes = Number(event.target.value)
                          if (Number.isFinite(minutes) && minutes >= 5) saveCleanup({ ...settings, intervalMinutes: minutes })
                        },
                      })),
                  ),
                  h(
                    'div',
                    { className: 'dcnb-row' },
                    h('label', { className: 'dcnb-row', style: { gap: 6 } },
                      h('input', {
                        type: 'checkbox',
                        checked: settings.enabled === true,
                        disabled: busy,
                        onChange: (event) => saveCleanup({ ...settings, enabled: event.target.checked }),
                      }),
                      h('span', { className: 'dcnb-muted' }, '开启自动删除'),
                    ),
                    /*
                     * 「允许删还有环境在跑的」这个开关已移除：环境开着就受保护，
                     * 不是可配置项。想删那种仓库，先关环境。
                     */
                    h('label', { className: 'dcnb-row', style: { gap: 6 } },
                      h('input', {
                        type: 'checkbox',
                        checked: settings.dryRun === true,
                        disabled: busy,
                        onChange: (event) => saveCleanup({ ...settings, dryRun: event.target.checked }),
                      }),
                      h('span', { className: 'dcnb-muted' }, '只记录不真删'),
                    ),
                    h('span', { className: 'dcnb-spacer' }),
                    h('button', { className: 'dcnb-btn', disabled: busy, onClick: runCycle }, '现在跑一轮'),
                  ),

                  h(
                    'dl',
                    { className: 'dcnb-kv', style: { marginTop: 10 } },
                    h('dt', null, '设置来源'), h('dd', null, cleanup.data?.source ?? '—'),
                    h('dt', null, '进程内定时器'),
                    h('dd', null, cleanup.data?.timer === null || cleanup.data?.timer === undefined
                      ? '未运行'
                      : `每 ${cleanup.data.timer.intervalMinutes} 分钟，下次 ${cleanup.data.timer.nextAt}`),
                    h('dt', null, '上次自动清理'),
                    h('dd', null, cleanup.data?.lastRun === null || cleanup.data?.lastRun === undefined
                      ? '—'
                      : `${cleanup.data.lastRun.at} · 删 ${cleanup.data.lastRun.deleted ?? 0} · 失败 ${cleanup.data.lastRun.failed ?? 0}`),
                    h('dt', null, '受保护（永不删）'),
                    h('dd', { className: 'dcnb-mono' }, protectedRepos.length === 0 ? '—' : protectedRepos.join('、')),
                  ),
                  h(
                    'p',
                    { className: 'dcnb-muted', style: { margin: '10px 0 0', lineHeight: 1.7 } },
                    '本进程内定时器只在 dsh 跑着的时候有效。要让它在你关掉 dsh 之后也继续，',
                    '用 ',
                    h('code', { className: 'dcnb-mono' }, 'cnb_cleanup_setup'),
                    ' 生成 .cnb.yml 的 crontab 片段 —— 云端只负责按点触发，判据与本机是同一份代码。',
                  ),
                ),
          ),
        h(
          Card,
          {
            title: `我的仓库 (${repos.data?.total ?? items.length})`,
          },
          /**
           * 过滤行：**搜索框在左，动作按钮在右**。
           *
           * 用户看这份列表的路径是「先找，再对找到的结果动手」—— 搜索框在左符合
           * 这个顺序；刷新与全选是对结果的批量动作，放右边。两者之间靠搜索框自己
           * 吃掉剩余宽度，不会和输入框边框黏在一起。
           */
          h(
            'div',
            { className: 'dcnb-row', style: { marginBottom: 10, gap: 8 } },
            h('input', {
              className: 'dcnb-input',
              placeholder: '过滤仓库路径',
              value: query,
              onChange: (event) => setQuery(event.target.value),
              style: { flex: '1 1 auto', minWidth: 0 },
            }),
            h('button', { className: 'dcnb-btn', onClick: repos.reload }, '刷新'),
            items.length === 0
              ? null
              : h(
                  'button',
                  { className: 'dcnb-btn', disabled: busy, onClick: toggleAll },
                  allVisibleSelected ? '取消全选' : '全选',
                ),
          ),
          // 批量操作条：只在有勾选时出现，避免一片常驻的删除按钮。
          selectedVisible.length === 0
            ? null
            : h(
                'div',
                { className: 'dcnb-row', style: { marginBottom: 10, padding: 8, border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 8 } },
                h('span', { className: 'dcnb-muted' }, `已选 ${selectedVisible.length} 个`),
                h('span', { className: 'dcnb-spacer' }),
                h('button', { className: 'dcnb-btn', disabled: busy, onClick: () => setSelected({}) }, '清空选择'),
                h('button', { className: 'dcnb-btn', disabled: busy, onClick: () => runBulk(false) }, '预览删除'),
                h(
                  'button',
                  {
                    className: 'dcnb-btn',
                    'data-tone': 'danger',
                    disabled: busy,
                    onClick: () => {
                      if (!window.confirm(`确定删除这 ${selectedVisible.length} 个仓库？不可撤销，且会删除仓库全部数据。`)) return
                      runBulk(true)
                    },
                  },
                  `删除选中的 ${selectedVisible.length} 个`,
                ),
              ),
          repos.status === 'loading' && repos.data === null
            ? h(Spinner)
            : items.length === 0
              ? h('div', { className: 'dcnb-empty' }, '没有匹配的仓库')
              : h(
                  'div',
                  { className: 'dcnb-list' },
                  items.map((repo) => {
                    const guarded = protectedRepos.includes(repo.slug)
                    const checked = selected[repo.slug] === true
                    return h(
                      'div',
                      { key: repo.slug, className: 'dcnb-item' },
                      h('input', {
                        type: 'checkbox',
                        checked,
                        disabled: busy || guarded,
                        onChange: () => toggle(repo.slug),
                        title: guarded ? '正在承载云网关（或 dsh 自己所在的仓库），不参与批量删除' : '选中以批量删除',
                        style: { marginTop: 2 },
                      }),
                      h(
                        'div',
                        { className: 'dcnb-main' },
                        h(
                          'div',
                          { className: 'dcnb-title' },
                          h('span', null, repo.slug),
                          h('span', { className: 'dcnb-tag' }, repo.visibility ?? '—'),
                          repo.environments.length > 0
                            ? h('span', { className: 'dcnb-tag', 'data-tone': 'ok' }, `${repo.environments.length} 个环境`)
                            : null,
                          guarded ? h('span', { className: 'dcnb-tag', 'data-tone': 'warn' }, '受保护') : null,
                        ),
                        h('div', { className: 'dcnb-muted', style: { marginTop: 2 } }, repo.description || '（无描述）'),
                      ),
                      h(
                        'div',
                        { className: 'dcnb-row' },
                        h(
                          'button',
                          {
                            className: 'dcnb-btn',
                            disabled: busy,
                            onClick: () =>
                              act('启动开发环境', async () => {
                                const started = await callApi('workspaces.open', { repo: repo.slug })
                                setLinks({
                                  title: `${repo.slug} · 启动结果`,
                                  rows: normaliseLinks(started),
                                  repo: repo.slug,
                                  sn: started.sn,
                                  starting: typeof started.webide !== 'string' || started.webide === '',
                                })
                                return started
                              }),
                          },
                          '启动开发',
                        ),
                        h(
                          'button',
                          {
                            className: 'dcnb-btn',
                            'data-tone': 'danger',
                            disabled: busy,
                            onClick: () => {
                              if (!window.confirm(`确定删除 ${repo.slug}？该操作会删除仓库全部数据。`)) return
                              act('删除仓库', () => callApi('repos.delete', { repo: repo.slug, confirm: true })).then(() => repos.reload())
                            },
                          },
                          '删除',
                        ),
                      ),
                    )
                  }),
                ),
        ),

        // 批量 / 自动清理。两张卡：一次性的批量删除结果，与设置驱动的自动清理。
        bulk === null
          ? null
          : h(
              Card,
              { title: bulk.dryRun === true ? '批量删除 · 预演结果' : '批量删除 · 结果' },
              h(
                'dl',
                { className: 'dcnb-kv' },
                h('dt', null, '计划'), h('dd', null, `${bulk.planned?.length ?? 0} 个`),
                h('dt', null, '已删除'), h('dd', null, `${bulk.deleted?.length ?? 0} 个`),
                h('dt', null, '失败'), h('dd', null, `${bulk.failed?.length ?? 0} 个`),
              ),
              (bulk.planned ?? []).length === 0
                ? null
                : h('div', { className: 'dcnb-mono', style: { marginTop: 8 } }, (bulk.planned ?? []).join('\n')),
              // 预演时就要说清「哪些仓库还要先停环境」—— 等到点确认才第一次知道，
              // 那会儿删除已经是不可逆的了。
              (bulk.stopFirst ?? []).length === 0
                ? null
                : h('div', { className: 'dcnb-muted', style: { marginTop: 8 } },
                    `其中 ${bulk.stopFirst.length} 个还有环境在跑，删除前会先停掉：${bulk.stopFirst.join('、')}`),
              (bulk.failed ?? []).length === 0
                ? null
                : h('div', { className: 'dcnb-mono', style: { marginTop: 8, color: 'var(--dsw-alias-state-error-primary)' } },
                    bulk.failed.map((row) => `${row.repo}：${row.error ?? ''}`).join('\n')),
              h('button', { className: 'dcnb-btn', style: { marginTop: 8 }, onClick: () => setBulk(null) }, '收起'),
            ),


      )
    }

/** 一条环境记录的唯一键：sn 优先，退回 pipeline_id。 */
    function environmentKey(workspace) {
      return String(workspace?.sn ?? workspace?.pipeline_id ?? '')
    }

    function EnvironmentsTab({ status, ui, updateUi }) {
      const persisted = (ui && ui.envs) || {}
      const [repo, setRepo] = useState(typeof persisted.repo === 'string' ? persisted.repo : '')
      const persistEnvs = useCallback((patch) => { if (typeof updateUi === 'function') updateUi('envs', patch) }, [updateUi])
      useEffect(() => { persistEnvs({ repo }) }, [repo, persistEnvs])
      const [actionError, setActionError] = useState(null)
      const [actionNote, setActionNote] = useState(null)
      const [links, setLinks] = useState(null)
      const workspaces = useApiState(() => callApi('workspaces.list', {}), [])
      const detail = useApiState(
        () => (repo.trim() === '' ? Promise.resolve(null) : callApi('repos.status', { repo: repo.trim() })),
        [repo],
      )
      /**
       * 多选集合。
       *
       * 用对象而不是 Set：`useState` 只有引用变了才重渲染，而 Set 的原地
       * add/delete 改的是同一个引用 —— 勾了但界面不动，是最难查的一类 bug。
       */
      const [selected, setSelected] = useState({})
      const [busy, setBusy] = useState(false)
      const cleanup = useApiState(() => callApi('cleanup.status', {}), [])

      const items = workspaces.data?.items ?? []
      /** 运行中的环境不可选：停/删一个正在被用的环境会丢未提交的工作。 */
      const isLive = (workspace) => String(workspace?.status ?? '').startsWith('running')
      const selectedList = items.filter((workspace) => selected[environmentKey(workspace)] === true)
      const selectableItems = items.filter((workspace) => !isLive(workspace))
      const allSelected = selectableItems.length > 0 && selectableItems.every((workspace) => selected[environmentKey(workspace)] === true)

      const toggle = useCallback((key) => {
        setSelected((current) => {
          const next = { ...current }
          if (next[key] === true) delete next[key]
          else next[key] = true
          return next
        })
      }, [])

      const toggleAll = useCallback(() => {
        setSelected((current) => {
          const next = { ...current }
          if (allSelected) {
            for (const workspace of selectableItems) delete next[environmentKey(workspace)]
            return next
          }
          for (const workspace of selectableItems) next[environmentKey(workspace)] = true
          return next
        })
      }, [allSelected, selectableItems])

      /** 批量停 / 删选中的环境。 */
      const actSelected = useCallback(async (action) => {
        if (selectedList.length === 0) return
        const verb = action === 'delete' ? '删除' : '停止'
        setBusy(true)
        setActionError(null)
        setActionNote(null)
        const done = []
        const failed = []
        for (const workspace of selectedList) {
          try {
            await callApi(
              action === 'delete' ? 'workspaces.delete' : 'workspaces.stop',
              { repo: workspace.slug, sn: workspace.sn },
            )
            done.push(environmentKey(workspace))
          } catch (error) {
            failed.push({ key: environmentKey(workspace), error: error.message })
          }
        }
        setSelected((current) => {
          const next = { ...current }
          for (const key of done) delete next[key]
          return next
        })
        setActionNote(`${verb} ${done.length} 个环境${failed.length === 0 ? '' : `，${failed.length} 个失败`}`)
        if (failed.length > 0) setActionError(failed.map((row) => `${row.key}：${row.error}`).join('\n'))
        workspaces.reload()
        setBusy(false)
      }, [selectedList, workspaces])

      /**
       * 一键清掉已结束的环境记录（自动清理那套判据的手动版）。
       *
       * 与「删除选中的」区别：这个走 `cleanup.environments`，用的是
       * 「超过 envMaxAgeHours 的 closed」这条判据，所以它不会碰刚结束的那几个；
       * 而勾选删除是「我现在就要删这些」，不看到期时间。
       */
      const cleanOld = useCallback(async (dryRun) => {
        setBusy(true)
        setActionError(null)
        setActionNote(null)
        try {
          const outcome = await callApi('cleanup.environments', dryRun ? { dryRun: true } : {})
          if (dryRun) {
            setActionNote(`预演：会清掉 ${outcome.plannedCount ?? 0} 条已结束的记录（超过 ${outcome.settings?.envMaxAgeHours ?? 2} 小时）`)
          } else {
            setActionNote(`已清掉 ${outcome.deleted?.length ?? 0} 条环境记录`)
            workspaces.reload()
          }
          if ((outcome.failed ?? []).length > 0) {
            setActionError((outcome.failed ?? []).map((row) => `${row.sn}：${row.error}`).join('\n'))
          }
        } catch (error) {
          setActionError(error.message)
        } finally {
          setBusy(false)
        }
      }, [workspaces])

      if (!status?.loggedIn) return h(Banner, { tone: 'error' }, '请先在「账号」页扫码登录 CNB')

      const act = useCallback(
        async (fn, label) => {
          setActionError(null)
          try {
            const result = await fn()
            workspaces.reload()
            if (repo.trim() !== '') detail.reload()
            if (result?.alreadyStopped === true) setActionError(`${label}：该环境已经结束`)
            else if (result?.via === 'build') setActionError(`${label}已提交（经仓库级流水线停止）`)
            else setActionError(`${label}已提交`)
          } catch (error) {
            setActionError(error.message)
          }
        },
        [detail, repo, workspaces],
      )

      /**
       * Resolved addresses per environment, kept for as long as the tab is open.
       *
       * A start result used to be the only place the links appeared, so they were
       * gone the moment the card was dismissed or the page reloaded. Caching them
       * by `repo/sn` means any environment can be re-expanded at any time, and the
       * addresses do not depend on having just started it.
       */
      const [addresses, setAddresses] = useState(() => readAddressCache())
      const [openRow, setOpenRow] = useState('')

      /** @param {string} slug @param {string} sn */
      const loadAddresses = useCallback(async (slug, sn) => {
        const key = `${slug}/${sn}`
        try {
          const result = await callApi('workspaces.detail', { repo: slug, sn })
          const rows = normaliseLinks(result ?? {})
          if (rows.length === 0) throw new Error('该环境暂无可用地址')
          setAddresses((previous) => {
            const next = { ...previous, [key]: { rows, error: null, portTemplate: result?.portTemplate ?? null, hint: result?.clientHint ?? null, at: Date.now() } }
            writeAddressCache(next)
            return next
          })
        } catch (error) {
          // Keep whatever was cached: the addresses do not become wrong because the
          // API is unreachable, and the person may simply want them copied again.
          setAddresses((previous) => {
            const cached = previous[key]
            const next = {
              ...previous,
              [key]: { rows: cached?.rows ?? [], error: error.message, portTemplate: cached?.portTemplate ?? null, at: cached?.at ?? 0 },
            }
            writeAddressCache(next)
            return next
          })
        }
      }, [])

      const toggleAddresses = useCallback(
        (slug, sn) => {
          const key = `${slug}/${sn}`
          setOpenRow((current) => (current === key ? '' : key))
          setActionError(null)
          // Fetch again on open so a started environment's new ports and entry
          // points show up; a cached list is still useful while it loads.
          void loadAddresses(slug, sn)
        },
        [loadAddresses],
      )

      const environments = detail.data?.environments ?? []
      const button = detail.data?.workspace

      return h(
        React.Fragment,
        null,
        /**
         * 顶部操作条：和「仓库」页同一套结构 —— 操作在上、列表居中、杂项在下。
         *
         * 「启动开发」原来只是页面底部「仓库开发按钮与状态」卡里的一个按钮，
         * 要先滚过整张环境列表才能点到。它是最常用的动作之一，提到顶部。
         */
        h(
          'div',
          { className: 'dcnb-row', style: { marginBottom: 10, gap: 8 } },
          h('span', { className: 'dcnb-muted', style: { fontSize: 12, alignSelf: 'center' } }, '启动开发环境：'),
          h('input', {
            className: 'dcnb-input',
            placeholder: 'group/name',
            value: repo,
            onChange: (event) => setRepo(event.target.value),
            style: { maxWidth: 260 },
          }),
          h(
            'button',
            {
              className: 'dcnb-btn',
              'data-tone': 'primary',
              disabled: repo.trim() === '',
              onClick: () =>
                act(async () => {
                  const started = await callApi('workspaces.open', { repo: repo.trim() })
                  setLinks({
                    title: `${repo.trim()} · 启动结果`,
                    rows: normaliseLinks(started),
                    repo: repo.trim(),
                    sn: started.sn,
                    starting: typeof started.webide !== 'string' || started.webide === '',
                  })
                  return started
                }, '启动开发环境'),
            },
            '启动',
          ),
          h('span', { className: 'dcnb-spacer' }),
        ),
        actionError === null ? null : h(Banner, null, actionError),
        links === null
          ? null
          : h(LinkList, {
              title: links.title,
              links: links.rows,
              onDismiss: () => setLinks(null),
              refreshLabel: links.starting ? '刷新地址（环境就绪后）' : '刷新地址',
              onRefresh:
                links.sn === null || links.sn === undefined
                  ? undefined
                  : async () => {
                      const detail = await callApi('workspaces.detail', { repo: links.repo, sn: links.sn }).catch(() => null)
                      setLinks({
                        ...links,
                        rows: normaliseLinks(detail ?? {}),
                        starting: typeof detail?.detail?.webide !== 'string',
                      })
                    },
            }),
        actionError === null ? null : h(Banner, null, actionError),
        actionNote === null ? null : h(Banner, { tone: 'ok' }, actionNote),
        h(
          Card,
          {
            title: `我的开发环境 (${workspaces.data?.total ?? 0})`,
          },
          /*
           * 环境记录清理放在这一页，和列表在一起 —— 因为要清的正是这个列表。
           * 之前它藏在「仓库」页的清理卡片里，用户看着一长串环境却要去别处找按钮。
           */
          h(
            'div',
            { className: 'dcnb-row', style: { marginBottom: 10, paddingBottom: 10, borderBottom: '1px solid var(--dsw-alias-border-l1)' } },
            h('span', { className: 'dcnb-muted' }, `共 ${workspaces.data?.total ?? items.length} 条，可勾选 ${selectableItems.length} 条`),
            h('span', { className: 'dcnb-spacer' }),
            h('button', { className: 'dcnb-btn', disabled: busy || items.length === 0, onClick: toggleAll },
              allSelected ? `取消全选` : `全选`),
            h('button', { className: 'dcnb-btn', onClick: workspaces.reload }, '刷新'),
            h('button', { className: 'dcnb-btn', disabled: busy, onClick: () => cleanOld(true) }, '预览旧记录'),
            h(
              'button',
              {
                className: 'dcnb-btn',
                disabled: busy,
                title: `清理超过 ${cleanup.data?.settings?.envMaxAgeHours ?? 2} 小时前结束的环境记录`,
                onClick: () => {
                  if (!window.confirm('确定清掉已结束的环境记录？运行中的环境不会被动到。')) return
                  cleanOld(false)
                },
              },
              '清理已结束的',
            ),
          ),
          /*
           * 自动清理的开关就放在这个列表下面 —— 它管的就是这个列表。
           *
           * 之前它藏在「仓库」页里，用户看着一长串环境记录，却要跑去另一页找开关。
           * 现在开关、手动按钮、列表在同一屏，因果关系是显然的。
           */
          h(
            'div',
            { className: 'dcnb-row', style: { marginBottom: 10, gap: 12 } },
            h('label', { className: 'dcnb-row', style: { gap: 6 } },
              h('input', {
                type: 'checkbox',
                checked: cleanup.data?.settings?.environments === true,
                disabled: busy || cleanup.data === null,
                onChange: async (event) => {
                  setBusy(true)
                  setActionError(null)
                  try {
                    await callApi('cleanup.settings', {
                      ...(cleanup.data?.settings ?? {}),
                      environments: event.target.checked,
                    })
                    setActionNote(event.target.checked ? '已开启自动清理已结束的环境记录' : '已关闭自动清理')
                    cleanup.reload()
                  } catch (error) {
                    setActionError(error.message)
                  } finally {
                    setBusy(false)
                  }
                },
              }),
              h('span', { className: 'dcnb-muted' }, '自动清理已结束的记录'),
            ),
            h('span', { className: 'dcnb-muted', style: { fontSize: 11 } },
              `超过 ${cleanup.data?.settings?.envMaxAgeHours ?? 2} 小时前结束的才会清；运行中的永远不动`),
          ),
          selectedList.length === 0
            ? null
            : h(
                'div',
                { className: 'dcnb-row', style: { marginBottom: 10, padding: 8, border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 8 } },
                h('span', { className: 'dcnb-muted' }, `已选 ${selectedList.length} 个`),
                h('span', { className: 'dcnb-spacer' }),
                h('button', { className: 'dcnb-btn', disabled: busy, onClick: () => setSelected({}) }, '清空选择'),
                h('button', { className: 'dcnb-btn', disabled: busy, onClick: () => actSelected('stop') }, '停止选中的'),
                h(
                  'button',
                  {
                    className: 'dcnb-btn',
                    'data-tone': 'danger',
                    disabled: busy,
                    onClick: () => {
                      if (!window.confirm(`确定删除这 ${selectedList.length} 个环境？正在运行的不在可勾选范围内。`)) return
                      actSelected('delete')
                    },
                  },
                  `删除选中的 ${selectedList.length} 个`,
                ),
              ),
          workspaces.status === 'loading' && workspaces.data === null
            ? h(Spinner)
            : (workspaces.data?.items ?? []).length === 0
              ? h('div', { className: 'dcnb-empty' }, '当前没有云原生开发环境')
              : h(
                  'div',
                  { className: 'dcnb-list' },
                  (workspaces.data?.items ?? []).map((workspace) => {
                    const key = environmentKey(workspace)
                    const live = isLive(workspace)
                    return h(
                      'div',
                      { key: workspace.pipeline_id ?? workspace.sn, className: 'dcnb-item' },
                      h('input', {
                        type: 'checkbox',
                        checked: selected[key] === true,
                        disabled: busy || live,
                        onChange: () => toggle(key),
                        title: live ? '运行中的环境不参与批量操作（会丢未提交的工作）' : '选中以批量停止 / 删除',
                        style: { marginTop: 2 },
                      }),
                      h(
                        'div',
                        { className: 'dcnb-main' },
                        h(
                          'div',
                          { className: 'dcnb-title' },
                          h('span', null, workspace.slug),
                          h(
                            'span',
                            { className: 'dcnb-tag', 'data-tone': workspace.status === 'running' ? 'ok' : undefined },
                            workspace.status === 'running' ? '运行中' : '已关闭',
                          ),
                          h('span', { className: 'dcnb-tag' }, workspace.branch ?? '—'),
                        ),
                        h(
                          'div',
                          { className: 'dcnb-muted', style: { marginTop: 2 } },
                          `${workspace.sn ?? '—'} · 已运行 ${formatDuration(workspace.duration)}`,
                        ),
                      ),
                      h(
                        'div',
                        { className: 'dcnb-row' },
                        h(
                          'button',
                          {
                            className: 'dcnb-btn',
                            'data-tone': openRow === `${workspace.slug}/${workspace.sn}` ? 'primary' : undefined,
                            onClick: () => toggleAddresses(workspace.slug, workspace.sn),
                          },
                          openRow === `${workspace.slug}/${workspace.sn}` ? '收起地址' : '地址',
                        ),
                        h(
                          'button',
                          {
                            className: 'dcnb-btn',
                            onClick: () => act(() => callApi('workspaces.stop', { repo: workspace.slug, sn: workspace.sn }), '停止环境'),
                          },
                          '停止',
                        ),
                        h(
                          'button',
                          {
                            className: 'dcnb-btn',
                            'data-tone': 'danger',
                            onClick: () => {
                              if (!window.confirm(`确定删除环境 ${workspace.sn}？`)) return
                              act(() => callApi('workspaces.delete', { repo: workspace.slug, sn: workspace.sn }), '删除环境')
                            },
                          },
                          '删除',
                        ),
                      ),
                      openRow === `${workspace.slug}/${workspace.sn}`
                        ? h(
                            'div',
                            { style: { flexBasis: '100%' } },
                            (() => {
                              const entry = addresses[`${workspace.slug}/${workspace.sn}`]
                              if (entry === undefined) return h('div', { className: 'dcnb-muted', style: { paddingTop: 6 } }, '读取地址…')
                              const rows = entry.rows ?? []
                              return h(
                                React.Fragment,
                                null,
                                entry.error === null ? null : h(Banner, null, entry.error),
                                rows.length === 0
                                  ? h('div', { className: 'dcnb-muted', style: { paddingTop: 6 } }, '暂无地址，点「刷新地址」重试')
                                  : h(LinkList, {
                                      title: `${workspace.slug} · ${workspace.sn}`,
                                      links: rows,
                                      inline: true,
                                      hint: entry.hint ?? null,
                                      refreshLabel: '刷新地址',
                                      onRefresh: () => loadAddresses(workspace.slug, workspace.sn),
                                    }),
                              )
                            })(),
                          )
                        : null,
                    )
                  }),
                ),
        ),
        h(
          Card,
          { title: '该仓库的开发按钮配置' },
          /**
           * 这里只做「查」，不再重复输入框和启动按钮 ——
           * 仓库名与「启动」都在顶部操作条上，两处并存会让人不知道该用哪个。
           */
          h(
            'p',
            { className: 'dcnb-muted', style: { margin: '0 0 8px', fontSize: 12 } },
            repo.trim() === ''
              ? '先在顶部填 group/name，这里会显示该仓库的开发按钮配置。'
              : `正在查看 ${repo.trim()} 的开发按钮配置。`,
          ),
          detail.status === 'error' ? h(Banner, null, detail.error) : null,
          detail.data === null
            ? null
            : h(
                React.Fragment,
                null,
                h(
                  'dl',
                  { className: 'dcnb-kv', style: { marginTop: 10 } },
                  h('dt', null, '仓库'),
                  h('dd', null, detail.data.info?.name ?? '—'),
                  h('dt', null, '默认分支'),
                  h('dd', null, detail.data.info?.defaultBranch ?? '—'),
                  h('dt', null, '最近构建'),
                  h('dd', null, detail.data.builds?.items?.[0]?.sn ?? '—'),
                  h('dt', null, '按钮来源'),
                  h(
                    'dd',
                    null,
                    button?.found
                      ? `.cnb/settings.yml @ ${button.ref}`
                      : button?.error
                        ? `读取失败：${button.error}`
                        : '未配置（使用平台默认按钮）',
                  ),
                  h('dt', null, '按钮名称'),
                  h('dd', null, button?.config?.button?.name ?? '—'),
                  h('dt', null, '按钮描述'),
                  h('dd', null, button?.config?.button?.description ?? '—'),
                  h('dt', null, 'CPU'),
                  h('dd', null, button?.config?.cpus === null || button?.config?.cpus === undefined ? '默认' : `${button.config.cpus} 核`),
                  h('dt', null, '禁用'),
                  h('dd', null, button?.config?.disabled === true ? '是' : button?.config?.disabled === false ? '否' : '—'),
                ),
                environments.length === 0
                  ? null
                  : h(
                      'div',
                      { style: { marginTop: 10 } },
                      h('div', { className: 'dcnb-muted' }, '该仓库的环境：'),
                      environments.map((environment) =>
                        h(
                          'div',
                          { key: environment.pipeline_id ?? environment.sn, className: 'dcnb-row', style: { marginTop: 6 } },
                          h('span', { className: 'dcnb-mono' }, environment.sn ?? environment.pipeline_id),
                          h('span', { className: 'dcnb-tag' }, environment.status ?? '—'),
                          h('span', { className: 'dcnb-muted' }, environment.branch ?? ''),
                          h(
                            'button',
                            {
                              className: 'dcnb-btn',
                              onClick: () => {
                                // 这里原本还有一句 set-selected 的调用，但本组件没有
                                // 对应的 useState —— 点一下就 ReferenceError、面板黑屏。
                                // act() 已经负责呈现结果，这行本来就是多余的。
                                act(
                                  () => callApi('workspaces.detail', { repo: repo.trim(), sn: environment.sn }),
                                  '读取环境地址',
                                )
                              },
                            },
                            '地址',
                          ),
                        ),
                      ),
                    ),
              ),
        ),
      )
    }

    const CREDIT_CSS = `
.dcnb-ai{display:inline-flex;align-items:center;gap:6px;font-size:13px;font-weight:500;font-variant-numeric:tabular-nums;white-space:nowrap;cursor:pointer;background:transparent;border:0;border-radius:9px;color:var(--dsw-alias-label-secondary);padding:5px 6px;line-height:20px}
.dcnb-ai:hover,.dcnb-ai:focus-visible,.dcnb-ai:has(+ :popover-open){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dcnb-ai-org{overflow:hidden;text-overflow:ellipsis;max-width:94px;font-weight:400}
.dcnb-ai-pop{box-sizing:border-box;position:fixed;inset:auto;margin:0;width:min(300px,calc(100vw - 24px));padding:15px 16px;border-radius:15px;border:1px solid var(--dsw-alias-border-l1);font-size:13px;line-height:1.55;box-shadow:0 6px 28px #0002;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);white-space:normal}
.dcnb-ai-pop header,.dcnb-ai-pop footer,.dcnb-ai-values{display:flex;justify-content:space-between;align-items:center;gap:10px}
.dcnb-ai-pop footer,.dcnb-ai-checked{color:var(--dsw-alias-label-secondary);font-size:12px;margin-top:10px}
.dcnb-ai-pop header span{max-width:58%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary)}
.dcnb-ai-pop button{background:none;border:0;color:inherit;font:inherit;padding:2px;cursor:pointer}
.dcnb-ai-pop button:hover{text-decoration:underline}
.dcnb-ai-values{margin-top:16px;font-variant-numeric:tabular-nums}
.dcnb-ai-track{height:6px;border-radius:6px;background:var(--dsw-alias-border-l1);margin-top:8px;overflow:hidden}
.dcnb-ai-track span{display:block;height:100%;border-radius:inherit}
@container (max-width:645px){.dcnb-ai-org{display:none}}
@container (max-width:560px){.dcnb-ai{padding-inline:1px;gap:4px;font-size:12px}.dcnb-ai-label{display:none}}
@container (max-width:300px){.dcnb-ai-number{display:none}}
`

    // Each view has at most one request in flight. A turn ending mid-request
    // queues one fresh read, so a slow response cannot starve the display.
    function watchUsage(op, publish) {
      const ai = op === 'usage.ai'
      let timer, started = 0, burstUntil = 0
      let running = false, expanded = false, live = true, disposed = false
      let pending = false, queued = false, invalidated = false
      let connected = false, failures = 0

      function schedule() {
        window.clearTimeout(timer)
        if (disposed || document.hidden || !live || pending) return
        const fast = running || expanded || Date.now() < burstUntil
        const interval = !ai ? 10_000 : !connected ? 60_000 : fast ? 5_000 : 20_000
        const delay = failures ? Math.min(60_000, 10_000 * 2 ** (failures - 1)) : interval
        timer = window.setTimeout(() => refresh(true), Math.max(1000, started + delay - Date.now()))
      }

      async function refresh(automatic = false) {
        if (disposed || document.hidden || (automatic && !live)) return
        if (pending) {
          queued = true
          return
        }
        window.clearTimeout(timer)
        pending = true
        started = Date.now()
        publish(prev => ({ ...prev, status: 'loading' }))
        try {
          const data = await callApi(op, automatic && !ai ? { live: true } : {})
          if (disposed || invalidated) return
          connected = data.connected === true
          const unreadable = ai ? connected && !Number.isFinite(data.used)
            : data.groups?.length && data.groups.every(group => group.used?.error)
          failures = unreadable ? failures + 1 : 0
          publish({ status: 'ready', data, checked: unreadable ? null : new Date(), error: null })
        } catch (error) {
          if (disposed || invalidated) return
          failures++
          publish({ status: 'error', data: null, checked: null, error: error.message })
        } finally {
          pending = false
          invalidated = false
          if (queued) {
            queued = false
            void refresh()
          } else schedule()
        }
      }

      function visibility() {
        if (document.hidden) window.clearTimeout(timer)
        else if (live) void refresh()
      }
      function reset() {
        invalidated = pending
        connected = false
        expanded = false
        burstUntil = 0
        publish({ status: 'loading', data: null, checked: null, error: null })
        void refresh()
      }
      document.addEventListener('visibilitychange', visibility)
      window.addEventListener('dcnb-credit-change', reset)
      void refresh()
      return {
        reload: () => refresh(),
        update(active, busy, open) {
          const ended = running && !busy
          const resume = !live && active
          const opening = !expanded && open
          running = busy
          expanded = open
          live = active
          if (ended && connected) burstUntil = Date.now() + 15_000
          if (resume || opening || (ended && connected)) void refresh()
          else schedule()
        },
        dispose() {
          disposed = true
          window.clearTimeout(timer)
          document.removeEventListener('visibilitychange', visibility)
          window.removeEventListener('dcnb-credit-change', reset)
        },
      }
    }

    function useUsageFeed(op, live = true, running = false, expanded = false) {
      const [state, setState] = useState({ status: 'loading', data: null })
      const feed = useRef(null)
      useEffect(() => {
        const watcher = watchUsage(op, setState)
        feed.current = watcher
        return () => watcher.dispose()
      }, [op])
      useEffect(() => { feed.current.update(live, running, expanded) }, [live, running, expanded, op])
      const checked = state.checked?.toLocaleTimeString('zh-CN', { hour12: false })
      return { ...state, checked, reload: () => feed.current.reload() }
    }

    function ComposerCredits({ useSession }) {
      const anchor = useRef(null)
      const pop = useRef(null)
      const running = useSession(s => s.running) ?? false
      const [expanded, setExpanded] = useState(false)
      const { data, status, reload, checked } = useUsageFeed('usage.ai', true, running, expanded)
      useEffect(() => {
        // Some DSH React versions only wire onToggle for <details>.
        const box = pop.current
        if (!box) {
          setExpanded(false)
          return
        }
        const toggle = () => setExpanded(box.matches(':popover-open'))
        box.addEventListener('toggle', toggle)
        return () => box.removeEventListener('toggle', toggle)
      }, [data?.connected])
      // 原生 popover 放在浏览器顶层，输入框的滚动与裁剪不会遮住额度明细。
      const position = useCallback(() => {
        const box = pop.current
        if (!box?.matches(':popover-open') || !anchor.current) return
        const rect = anchor.current.getBoundingClientRect()
        const x = rect.left + rect.width / 2 - box.offsetWidth / 2
        const y = rect.top - box.offsetHeight - 8
        box.style.left = Math.max(12, Math.min(x, window.innerWidth - box.offsetWidth - 12)) + 'px'
        box.style.top = Math.max(8, y > 8 ? y : rect.bottom + 8) + 'px'
      }, [])
      useEffect(() => {
        window.addEventListener('resize', position)
        return () => window.removeEventListener('resize', position)
      }, [position])
      useEffect(position, [position, data, status])
      if (!data?.connected || !data.slug) return null

      const { slug, used, total } = data
      const ratio = Number.isFinite(used) && total > 0 ? used / total : null
      const pct = ratio === null ? '—' : new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 2 }).format(ratio)
      const level = ratio === null ? 0 : Math.min(100, ratio * 100)
      const color = ratio >= 0.9 ? 'var(--dsw-alias-state-error-primary, #de665b)' : ratio >= 0.75 ? '#d98b28' : '#419975'
      const amount = n => Number.isFinite(n) ? (n / 1000).toLocaleString('zh-CN', { maximumFractionDigits: 3 }) : '—'
      const summary = `${slug} · 本月 AI Credits 已用 ${amount(used)} / ${amount(total)}（${pct}）`
      return h(React.Fragment, null,
        h('style', null, CREDIT_CSS),
        h('button', {
          type: 'button', ref: anchor, className: 'dcnb-ai', title: summary, 'aria-label': summary, 'aria-haspopup': 'dialog',
          onClick: () => { pop.current.togglePopover(); position() },
        },
        h('svg', { width: 17, height: 17, viewBox: '0 0 20 20', fill: 'none', 'aria-hidden': true },
          h('circle', { cx: 10, cy: 10, r: 7.5, stroke: 'currentColor', strokeWidth: 2.5, opacity: 0.24 }),
          h('circle', { cx: 10, cy: 10, r: 7.5, pathLength: 100, stroke: color, strokeWidth: 2.5,
            strokeDasharray: level + ' 100', transform: 'rotate(-90 10 10)' })),
        h('span', { className: 'dcnb-ai-org' }, slug),
        h('span', { className: 'dcnb-ai-label' }, 'AI'),
        h('span', { className: 'dcnb-ai-number' }, pct)),
        h('div', { ref: pop, popover: 'auto', className: 'dcnb-ai-pop', role: 'dialog', 'aria-label': '组织 AI 用量' },
          h('header', null, h('strong', null, '本月 AI 用量'),
            h('span', { title: slug }, slug)),
          h('div', { className: 'dcnb-ai-values' }, h('span', null, `${amount(used)} / ${amount(total)} Credits`),
            h('strong', { style: { color } }, pct)),
          h('div', { className: 'dcnb-ai-track' }, h('span', { style: { width: level + '%', background: color } })),
          h('footer', null,
            h('span', null, !Number.isFinite(used) ? '用量不可读，请检查组织权限'
                : ratio === null ? '暂无可比较的额度'
                  : used > total ? `超出 ${amount(used - total)} Credits` : `剩余 ${amount(total - used)} Credits`),
            h('button', { type: 'button', disabled: status === 'loading', onClick: reload }, status === 'loading' ? '刷新中…' : '刷新')),
          checked ? h('div', { className: 'dcnb-ai-checked' }, `${checked} 查询 · 以 CNB 入账为准`) : null))
    }

    function UsageTab({ status }) {
      if (!status?.loggedIn) return h(Banner, { tone: 'error' }, '请先在「账号」页扫码登录 CNB')
      return h(UsageDashboard)
    }

    function UsageDashboard() {
      const [live, setLive] = useState(true)
      const usage = useUsageFeed('usage.list', live)

      if (usage.status === 'loading' && usage.data === null) return h(Spinner, { label: '读取用量…' })
      if (usage.status === 'error') return h(Banner, null, usage.error,
        h('button', { className: 'dcnb-btn', onClick: usage.reload }, '重试'))

      const groups = usage.data?.groups ?? []
      if (groups.length === 0) return h('div', { className: 'dcnb-empty' }, '没有可读取的组织')

      return h(
        React.Fragment,
        null,
        h(
          'div',
          { className: 'dcnb-row' },
          h('span', { className: 'dcnb-muted' }, `统计月份 ${usage.data?.month ?? '—'}`),
          h('span', { className: 'dcnb-spacer' }),
          h(
            'label',
            { className: 'dcnb-row', style: { gap: 6 } },
            h('input', { type: 'checkbox', checked: live, onChange: (event) => setLive(event.target.checked) }),
            h('span', { className: 'dcnb-muted', style: { fontSize: 11 } }, live ? '每 10 秒自动刷新' : '已暂停刷新'),
          ),
          h('button', { className: 'dcnb-btn', disabled: usage.status === 'loading', onClick: usage.reload }, usage.status === 'loading' ? '刷新中…' : '刷新'),
          usage.checked ? h('span', { className: 'dcnb-muted', style: { fontSize: 11 } }, `上次查询 ${usage.checked}`) : null,
        ),
        groups.map((group) =>
          h(
            Card,
            { key: group.slug, title: group.slug },
            h(
              'div',
              { className: 'dcnb-grid' },
              (group.metrics ?? []).map((metric) =>
                h(
                  'div',
                  { key: metric.id, style: { minWidth: 140 } },
                  h('div', { className: 'dcnb-muted', style: { fontSize: 11 } }, metric.label),
                  h(
                    'div',
                    { style: { fontWeight: 600 } },
                    `${formatMetric(metric, metric.used)} / ${formatMetric(metric, metric.total)}`,
                  ),
                  h(
                    'div',
                    { className: 'dcnb-meter', title: metric.ratio === null ? '无可比额度' : `${Math.round(metric.ratio * 100)}%` },
                    h('span', {
                      'data-sev': metric.severity,
                      style: { width: `${metric.ratio === null ? 0 : Math.min(100, Math.round(metric.ratio * 100))}%` },
                    }),
                  ),
                ),
              ),
            ),
            group.used?.error
              ? h('p', { className: 'dcnb-muted', title: group.used.error, style: { margin: '8px 0 0' } },
                  /no permission|errcode 7\b/i.test(group.used.error)
                    ? '当前账号无权查看此组织的用量，请联系组织管理员。'
                    : `用量不可读：${group.used.error}`)
              : null,
            (group.repos ?? []).length === 0
              ? null
              : h(
                  'details',
                  { style: { marginTop: 10 } },
                  h('summary', { className: 'dcnb-muted', style: { cursor: 'pointer' } }, `仓库用量 Top ${Math.min(8, group.repos.length)}`),
                  h(
                    'div',
                    { style: { marginTop: 8 } },
                    group.repos.slice(0, 8).map((row) =>
                      h(
                        'div',
                        { key: row.slug, className: 'dcnb-row', style: { justifyContent: 'space-between', padding: '2px 0' } },
                        h('span', { className: 'dcnb-mono' }, row.slug),
                        h('span', { className: 'dcnb-muted' }, formatBytes(Number(row.volume))),
                      ),
                    ),
                  ),
                ),
          ),
        ),
      )
    }

    // ------------------------------------------------------------------- page

    /**
     * 云网关：一条龙开通「跑在云环境里的 AI 网关」，并把结果接进 dsh。
     *
     * 这一页之所以存在，是因为在本机直连 CNB 网关走不通：网关只接受流水线令牌，
     * 而该令牌与仓库、与管道生命周期绑定，拿到别处使用会被网络策略拦下（10412）。
     * 所以代理必须跑在云环境里，经端口预览域名对外 —— 这一页就是把那条链路自动化，
     * 并在校验时区分渠道授权、模型权限和响应格式问题。
     */
    /**
     * 品牌图标：各厂商的**真实 logo**（矢量路径，内联）。
     *
     * 路径取自 simple-icons（DeepSeek / MiniMax / 小米 / 腾讯混元）与
     * 阶跃官网的 step_favicon.svg —— 都是厂商自己的标志，不是画的。
     * 内联而不是引外链：外链受网络与防盗链影响，断了就是一片破图。
     *
     * 智谱（GLM）的官网只提供位图，拿不到干净的矢量路径，所以它退回
     * 「品牌色 + 字母」的占位，其余五个都是真 logo。
     */
    const BRAND_LOGOS = {
      deepseek: { vb: 24, d: "M23.748 4.651c-.254-.124-.364.113-.512.233-.051.04-.094.09-.137.137-.372.397-.806.657-1.373.626-.829-.046-1.537.214-2.163.848-.133-.782-.575-1.248-1.247-1.548-.352-.155-.708-.311-.955-.65-.172-.24-.219-.509-.305-.774-.055-.16-.11-.323-.293-.35-.2-.031-.278.136-.356.276-.313.572-.434 1.202-.422 1.84.027 1.436.633 2.58 1.838 3.393.137.094.172.187.129.323-.082.28-.18.553-.266.833-.055.179-.137.218-.328.14a5.5 5.5 0 0 1-1.737-1.179c-.857-.828-1.631-1.743-2.597-2.46a12 12 0 0 0-.689-.47c-.985-.957.13-1.743.387-1.836.27-.098.094-.433-.778-.428-.872.003-1.67.295-2.687.685a3 3 0 0 1-.465.136 9.6 9.6 0 0 0-2.883-.101c-1.885.21-3.39 1.1-4.497 2.622C.082 8.776-.231 10.854.152 13.02c.403 2.284 1.568 4.175 3.36 5.653 1.857 1.533 3.997 2.284 6.438 2.14 1.482-.085 3.132-.284 4.994-1.86.47.234.962.328 1.78.398.629.058 1.235-.031 1.705-.129.735-.155.684-.836.418-.961-2.155-1.004-1.682-.595-2.112-.926 1.095-1.295 2.768-3.598 3.284-6.733.05-.346.115-.834.108-1.114-.004-.171.035-.238.23-.257a4.2 4.2 0 0 0 1.545-.475c1.397-.763 1.96-2.016 2.093-3.517.02-.23-.004-.467-.247-.588M11.58 18.168c-2.088-1.642-3.101-2.183-3.52-2.16-.39.024-.32.472-.234.763.09.288.207.487.371.74.114.167.192.416-.113.603-.673.416-1.842-.14-1.897-.168-1.361-.801-2.5-1.86-3.301-3.306-.775-1.393-1.225-2.888-1.299-4.482-.02-.385.094-.522.477-.592a4.7 4.7 0 0 1 1.53-.038c2.131.311 3.946 1.264 5.467 2.774.868.86 1.525 1.887 2.202 2.89.72 1.066 1.494 2.082 2.48 2.915.348.291.626.513.892.677-.802.09-2.14.109-3.055-.615zm1.001-6.44a.306.306 0 0 1 .415-.287.3.3 0 0 1 .113.074.3.3 0 0 1 .086.214c0 .17-.136.307-.308.307a.303.303 0 0 1-.306-.307m3.11 1.596c-.2.081-.4.151-.591.16a1.25 1.25 0 0 1-.798-.254c-.274-.23-.47-.358-.551-.758a1.7 1.7 0 0 1 .015-.588c.07-.327-.007-.537-.238-.727-.188-.156-.426-.199-.689-.199a.6.6 0 0 1-.254-.078.253.253 0 0 1-.114-.358 1 1 0 0 1 .192-.21c.356-.202.767-.136 1.146.016.352.144.618.408 1.001.782.392.451.462.576.685.915.176.264.336.536.446.848.066.194-.02.353-.25.45", color: "#5786FE" },
      minimax: { vb: 24, d: "M11.43 3.92a.86.86 0 1 0-1.718 0v14.236a1.999 1.999 0 0 1-3.997 0V9.022a.86.86 0 1 0-1.718 0v3.87a1.999 1.999 0 0 1-3.997 0V11.49a.57.57 0 0 1 1.139 0v1.404a.86.86 0 0 0 1.719 0V9.022a1.999 1.999 0 0 1 3.997 0v9.134a.86.86 0 0 0 1.719 0V3.92a1.998 1.998 0 1 1 3.996 0v11.788a.57.57 0 1 1-1.139 0zm10.572 3.105a2 2 0 0 0-1.999 1.997v7.63a.86.86 0 0 1-1.718 0V3.923a1.999 1.999 0 0 0-3.997 0v16.16a.86.86 0 0 1-1.719 0V18.08a.57.57 0 1 0-1.138 0v2a1.998 1.998 0 0 0 3.996 0V3.92a.86.86 0 0 1 1.719 0v12.73a1.999 1.999 0 0 0 3.996 0V9.023a.86.86 0 1 1 1.72 0v6.686a.57.57 0 0 0 1.138 0V9.022a2 2 0 0 0-1.998-1.997", color: "#E73562" },
      xiaomi: { vb: 24, d: "M12 0C8.016 0 4.756.255 2.493 2.516.23 4.776 0 8.033 0 12.012c0 3.98.23 7.235 2.494 9.497C4.757 23.77 8.017 24 12 24c3.983 0 7.243-.23 9.506-2.491C23.77 19.247 24 15.99 24 12.012c0-3.984-.233-7.243-2.502-9.504C19.234.252 15.978 0 12 0zM4.906 7.405h5.624c1.47 0 3.007.068 3.764.827.746.746.827 2.233.83 3.676v4.54a.15.15 0 0 1-.152.147h-1.947a.15.15 0 0 1-.152-.148V11.83c-.002-.806-.048-1.634-.464-2.051-.358-.36-1.026-.441-1.72-.458H7.158a.15.15 0 0 0-.151.147v6.98a.15.15 0 0 1-.152.148H4.906a.15.15 0 0 1-.15-.148V7.554a.15.15 0 0 1 .15-.149zm12.131 0h1.949a.15.15 0 0 1 .15.15v8.892a.15.15 0 0 1-.15.148h-1.949a.15.15 0 0 1-.151-.148V7.554a.15.15 0 0 1 .151-.149zM8.92 10.948h2.046c.083 0 .15.066.15.147v5.352a.15.15 0 0 1-.15.148H8.92a.15.15 0 0 1-.152-.148v-5.352a.15.15 0 0 1 .152-.147Z", color: "#FF6900" },
      tencenthy: { vb: 24, d: "M12 0a1 1 0 0 1 0 24 1 1 0 0 1 0-24m1.65 1.12c.533.097 1.023.233 1.41.404 6.086 2.686 7.398 9.217 1.603 14.341a3.782 3.782 0 0 1-6.126-1.75 3.66 3.66 0 0 1-.095-1.622c-1.934.6-3.295 2.305-3.524 4.45-.204 1.912.324 4.044 2.056 5.634A11 11 0 1 0 13.65 1.12M2.748 6.21A11 11 0 0 0 8.9 22.55c-5.377-4.022-6.06-8.4-2.43-13.87a2.234 2.234 0 1 0-3.722-2.47m10.157-5.172c4.408 1.33 3.61 5.41 2.447 6.924-.86 1.117-2.922 1.46-3.708 2.238a4.18 4.18 0 0 0-1.212 2.292A5.3 5.3 0 0 1 12 12.258a5.672 5.672 0 0 0 1.404-11.169 11 11 0 0 0-.5-.052", color: "#0052D9" },
      stepfun: { vb: 20, d: "M10,0C4.48,0,0,4.48,0,10s4.48,10,10,10,10-4.48,10-10S15.52,0,10,0ZM7.3,16.34h-3.65v-3.65h3.65v3.65ZM11.82,16.34h-3.65v-3.65h3.65v3.65ZM11.82,11.83h-3.65v-3.66h3.65v3.66ZM11.82,7.31h-3.65v-3.65h3.65v3.65ZM16.34,7.31h-3.65v-3.66h3.65v3.66Z", color: "#FFFFFF" },
      zhipu: { vb: 24, d: "M11.991 23.503a.24.24 0 00-.244.248.24.24 0 00.244.249.24.24 0 00.245-.249.24.24 0 00-.22-.247l-.025-.001zM9.671 5.365a1.697 1.697 0 011.099 2.132l-.071.172-.016.04-.018.054c-.07.16-.104.32-.104.498-.035.71.47 1.279 1.186 1.314h.366c1.309.053 2.338 1.173 2.286 2.523-.052 1.332-1.152 2.38-2.478 2.327h-.174c-.715.018-1.274.64-1.239 1.368 0 .124.018.23.053.337.209.373.54.658.96.8.75.23 1.517-.125 1.9-.782l.018-.035c.402-.64 1.17-.96 1.92-.711.854.284 1.378 1.226 1.099 2.167a1.661 1.661 0 01-2.077 1.102 1.711 1.711 0 01-.907-.711l-.017-.035c-.2-.323-.463-.58-.851-.711l-.056-.018a1.646 1.646 0 00-1.954.746 1.66 1.66 0 01-1.065.764 1.677 1.677 0 01-1.989-1.279c-.209-.906.332-1.83 1.257-2.043a1.51 1.51 0 01.296-.035h.018c.68-.071 1.151-.622 1.116-1.333a1.307 1.307 0 00-.227-.693 2.515 2.515 0 01-.366-1.403 2.39 2.39 0 01.366-1.208c.14-.195.21-.444.227-.693.018-.71-.506-1.261-1.186-1.332l-.07-.018a1.43 1.43 0 01-.299-.07l-.05-.019a1.7 1.7 0 01-1.047-2.114 1.68 1.68 0 012.094-1.101zm-5.575 10.11c.26-.264.639-.367.994-.27.355.096.633.379.728.74.095.362-.007.748-.267 1.013-.402.41-1.053.41-1.455 0a1.062 1.062 0 010-1.482zm14.845-.294c.359-.09.738.024.992.297.254.274.344.665.237 1.025-.107.36-.396.634-.756.718-.551.128-1.1-.22-1.23-.781a1.05 1.05 0 01.757-1.26zm-.064-4.39c.314.32.49.753.49 1.206 0 .452-.176.886-.49 1.206-.315.32-.74.5-1.185.5-.444 0-.87-.18-1.184-.5a1.727 1.727 0 010-2.412 1.654 1.654 0 012.369 0zm-11.243.163c.364.484.447 1.128.218 1.691a1.665 1.665 0 01-2.188.923c-.855-.36-1.26-1.358-.907-2.228a1.68 1.68 0 011.33-1.038c.593-.08 1.183.169 1.547.652zm11.545-4.221c.368 0 .708.2.892.524.184.324.184.724 0 1.048a1.026 1.026 0 01-.892.524c-.568 0-1.03-.47-1.03-1.048 0-.579.462-1.048 1.03-1.048zm-14.358 0c.368 0 .707.2.891.524.184.324.184.724 0 1.048a1.026 1.026 0 01-.891.524c-.569 0-1.03-.47-1.03-1.048 0-.579.461-1.048 1.03-1.048zm10.031-1.475c.925 0 1.675.764 1.675 1.706s-.75 1.705-1.675 1.705-1.674-.763-1.674-1.705c0-.942.75-1.706 1.674-1.706zm-2.626-.684c.362-.082.653-.356.761-.718a1.062 1.062 0 00-.238-1.028 1.017 1.017 0 00-.996-.294c-.547.14-.881.7-.752 1.257.13.558.675.907 1.225.783zm0 16.876c.359-.087.644-.36.75-.72a1.062 1.062 0 00-.237-1.019 1.018 1.018 0 00-.985-.301 1.037 1.037 0 00-.762.717c-.108.361-.017.754.239 1.028.245.263.606.377.953.305l.043-.01zM17.19 3.5a.631.631 0 00.628-.64c0-.355-.279-.64-.628-.64a.631.631 0 00-.628.64c0 .355.28.64.628.64zm-10.38 0a.631.631 0 00.628-.64c0-.355-.28-.64-.628-.64a.631.631 0 00-.628.64c0 .355.279.64.628.64zm-5.182 7.852a.631.631 0 00-.628.64c0 .354.28.639.628.639a.63.63 0 00.627-.606l.001-.034a.62.62 0 00-.628-.64zm5.182 9.13a.631.631 0 00-.628.64c0 .355.279.64.628.64a.631.631 0 00.628-.64c0-.355-.28-.64-.628-.64zm10.38.018a.631.631 0 00-.628.64c0 .355.28.64.628.64a.631.631 0 00.628-.64c0-.355-.279-.64-.628-.64zm5.182-9.148a.631.631 0 00-.628.64c0 .354.279.639.628.639a.631.631 0 00.628-.64c0-.355-.28-.64-.628-.64zm-.384-4.992a.24.24 0 00.244-.249.24.24 0 00-.244-.249.24.24 0 00-.244.249c0 .142.122.249.244.249zM11.991.497a.24.24 0 00.245-.248A.24.24 0 0011.99 0a.24.24 0 00-.244.249c0 .133.108.236.223.247l.021.001zM2.011 6.36a.24.24 0 00.245-.249.24.24 0 00-.244-.249.24.24 0 00-.244.249.24.24 0 00.244.249zm0 11.263a.24.24 0 00-.243.248.24.24 0 00.244.249.24.24 0 00.244-.249.252.252 0 00-.244-.248zm19.995-.018a.24.24 0 00-.245.248.24.24 0 00.245.25.24.24 0 00.244-.25.252.252 0 00-.244-.248z", color: '#3859FF' },
    }

    /** 没有矢量 logo 的品牌：用品牌色方块 + 字母兜底。 */
    const BRAND_FALLBACK = {
      moonshot: { label: 'K', color: '#617189' },
      qwen: { label: 'Q', color: '#7658e5' },
    }

    function BrandIcon({ brand, size = 16 } = {}) {
      const logo = BRAND_LOGOS[brand]
      const fallback = BRAND_FALLBACK[brand]
      if (logo !== undefined) {
        return h(
          'svg',
          {
            width: size, height: size, viewBox: `0 0 ${logo.vb} ${logo.vb}`,
            fill: logo.color, 'aria-hidden': true,
            style: { flex: '0 0 auto', display: 'block' },
          },
          h('path', { d: logo.d }),
        )
      }
      if (fallback === undefined) return null
      return h(
        'span',
        {
          'aria-hidden': true,
          style: {
            width: size, height: size, borderRadius: 5, flex: '0 0 auto',
            display: 'grid', placeItems: 'center',
            background: "color-mix(in srgb," + fallback.color + " 22%,transparent)",
            color: fallback.color,
            fontSize: size * 0.6, fontWeight: 700, lineHeight: 1,
          },
        },
        fallback.label,
      )
    }

    /**
    /**
     * 项目地址守护。
     *
     * ## 它解决什么
     *
     * 环境重建（自动续期 / 手动重启 / 平台回收）后，端口预览前缀会变，
     * 旧地址立刻 302。这里负责把「配置里的地址」与「环境的真实地址」对齐。
     *
     * ## 两类仓库，自动化程度不同
     *
     *   📦 模型导入仓库  地址变了 → 自动改写 dsh 的 provider 配置（全自动）
     *   🔧 其他仓库      地址变了 → 记录并展示，供复制（不同项目用途不同，
     *                    插件不可能知道地址该写进哪里，所以只给最新值）
     *
     * 「其他仓库」自动从环境列表发现，不用手工登记。
     */
    function SyncStatusCard() {
      const [state, setState] = useState(null)
      const [spaces, setSpaces] = useState(null)
      const [busy, setBusy] = useState(null)
      const [note, setNote] = useState(null)
      const [copied, setCopied] = useState(null)
      /** 可勾选的仓库清单（含 locked 标记）。 */
      const [watch, setWatch] = useState(null)
      /** 用户勾选的仓库（受控状态，保存后以后端返回为准）。 */
      const [selectedRepos, setSelectedRepos] = useState([])
      const [saved, setSaved] = useState(false)

      const loadState = useCallback(async () => {
        try {
          setState(await callApi('cloud.syncStatus', {}))
        } catch (error) {
          setState({ error: error.message })
        }
      }, [])

      const loadSpaces = useCallback(async () => {
        try {
          const list = await callApi('workspaces.list', { page: 1, pageSize: 50 })
          setSpaces(list.items ?? [])
        } catch {
          setSpaces([])
        }
      }, [])

      const loadWatch = useCallback(async () => {
        try {
          const data = await callApi('cloud.watchList', {})
          setWatch(data)
          setSelectedRepos(data.selected ?? [])
        } catch {
          setWatch({ candidates: [], selected: [] })
        }
      }, [])

      /** 保存勾选（整体覆盖）。 */
      const saveWatch = useCallback(async (list) => {
        setBusy('watch')
        try {
          const result = await callApi('cloud.watchSet', { list })
          setSelectedRepos(result.list ?? list)
          setSaved(true)
          setTimeout(() => setSaved(false), 1500)
        } catch (error) {
          setNote(`保存失败：${error.message}`)
        } finally {
          setBusy(null)
        }
      }, [])

      useEffect(() => {
        void loadState()
        void loadSpaces()
        void loadWatch()
        // 巡检是 5 分钟一跳，10 秒轮询足够看出变化，又不会把接口打满。
        const timer = setInterval(() => { void loadState(); void loadSpaces(); void loadWatch() }, 10_000)
        return () => clearInterval(timer)
      }, [loadState, loadSpaces, loadWatch])

      /** 手动同步一个仓库；repo 为空表示同步当前配置的云网关。 */
      const syncOne = useCallback(async (repo) => {
        setBusy(repo ?? '__default__')
        setNote(null)
        try {
          const outcome = await callApi('cloud.syncNow', repo === null ? {} : { repo })
          if (outcome.changed === true) {
            setNote(`已更新：${outcome.current ?? '（空）'} → ${outcome.actual}`)
          } else if (typeof outcome.url === 'string') {
            setNote(`${outcome.repo} 当前地址：${outcome.url}`)
          } else {
            setNote(`${repo ?? '云网关'}：${outcome.reason ?? '地址一致'}`)
          }
          await loadState()
          await loadSpaces()
        } catch (error) {
          setNote(`同步失败：${error.message}`)
        } finally {
          setBusy(null)
        }
      }, [loadState, loadSpaces])

      const copy = useCallback(async (text, key) => {
        try {
          await navigator.clipboard.writeText(text)
          setCopied(key)
          setTimeout(() => setCopied(null), 1500)
        } catch {
          setNote('复制失败，请手动选择文本')
        }
      }, [])

      /**
       * 环境 → 地址。前缀就是环境的 business_id，
       * 端口取环境里跑的那个（网关固定 8794，其余用 3080 兜底）。
       */
      const addressOf = (entry) => {
        const prefix = entry?.business_id
        if (typeof prefix !== 'string' || prefix === '') return null
        const port = /gateway/.test(String(entry?.slug ?? '')) ? 8794 : 3080
        return `https://${prefix}-${port}.cnb.run`
      }

      const gatewayRepo = state?.repo ?? null
      const running = (spaces ?? []).filter((entry) => String(entry?.status ?? '') === 'running')
      const gatewayRow = gatewayRepo === null ? null : running.find((entry) => entry.slug === gatewayRepo) ?? null

      const statusTag = state === null || state.error !== undefined
        ? h('span', { className: 'dcnb-tag', 'data-tone': 'warn', style: { fontSize: 10.5 } }, '读取中…')
        : h(
            'span',
            { className: 'dcnb-tag', 'data-tone': state.enabled === true ? 'ok' : 'warn', style: { fontSize: 10.5 } },
            state.enabled === true ? `自动 · 每 ${Math.round((state.intervalMs ?? 900000) / 60000)} 分钟` : '未运行',
          )

      return h(
        Card,
        {
          title: h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 8 } },
            h('span', null, '项目地址自愈'),
            statusTag,
          ),
        },
        state !== null && state.error !== undefined
          ? h(Banner, { tone: 'error' }, `读取同步状态失败：${state.error}`)
          : h(
              'p',
              { className: 'dcnb-muted', style: { margin: '0 0 10px', lineHeight: 1.7, fontSize: 11.5 } },
              '环境重建后端口预览前缀会变。巡检每轮先比对环境实例，没重建就跳过（不读日志、不耗核时），重建了才采集新地址 —— ',
              '模型导入仓库会自动改写 dsh 配置；已勾选的其他仓库会在停止后自动启动，地址可在此复制。',
            ),

        /* ---------------- 📦 模型导入仓库 ---------------- */
        h(
          'div',
          { style: { marginBottom: 14 } },
          h('div', { className: 'dcnb-row', style: { marginBottom: 6 } },
            h('span', { style: { fontSize: 11.5, fontWeight: 600 } }, '📦 模型导入仓库'),
            h('span', { className: 'dcnb-muted', style: { fontSize: 11 } }, '地址变了自动改写 dsh 配置'),
          ),
          gatewayRow === null && state?.repo === null
            ? h('div', { className: 'dcnb-muted', style: { fontSize: 11.5, padding: '6px 0' } }, '还没有配置云网关')
            : h(
                'div',
                { className: 'dcnb-regrow' },
                h('span', { className: 'dcnb-regrow-name' }, gatewayRepo ?? '（未知仓库）'),
                /**
                 * 地址取值优先级：
                 *   1. 从环境列表的 business_id 算出（最新、最可靠）
                 *   2. syncState.current（后端刚比对过的配置值）
                 *   3. 都拿不到才显示横线
                 *
                 * 之前只取第一个，环境列表还没加载完时整列是空的 ——
                 * 而「看不到地址」正是这个卡片要避免的事。
                 */
                h('span', { className: 'dcnb-regrow-meta' }, addressOf(gatewayRow) ?? state?.current ?? state?.url ?? '—'),
                h(
                  'button',
                  { className: 'dcnb-btn', disabled: busy !== null, onClick: () => void syncOne(null), style: { fontSize: 11, padding: '3px 10px' } },
                  busy === '__default__' ? '同步中…' : '立即同步',
                ),
              ),
        ),

        /* ---------------- 🔧 其他仓库（可选择） ---------------- */
        h(
          'div',
          { style: { marginBottom: 10 } },
          h('div', { className: 'dcnb-row', style: { marginBottom: 6 } },
            h('span', { style: { fontSize: 11.5, fontWeight: 600 } }, '🔧 其他仓库'),
            h('span', { className: 'dcnb-muted', style: { fontSize: 11 } },
              watch === null ? '加载中…' : `已选 ${selectedRepos.length} / ${watch.candidates.length}`),
            h('span', { className: 'dcnb-spacer' }),
            watch === null
              ? null
              : h(
                  'button',
                  {
                    className: 'dcnb-btn',
                    disabled: busy !== null,
                    onClick: () => void saveWatch(selectedRepos.length === watch.candidates.filter((c) => c.locked !== true).length
                      ? []
                      : watch.candidates.filter((c) => !c.locked).map((c) => c.repo)),
                    style: { fontSize: 11, padding: '3px 10px' },
                  },
                  saved === true ? '已保存' : '全选 / 全不选',
                ),
          ),
          /**
           * 勾选式清单。
           *
           * 用户在这里决定「哪些仓库要纳入地址守护」：勾上就守，取消就不守。
           * 网关仓库锁定不可取消 —— 它是本插件自己的，地址必须跟上，
           * 取消它等于让插件自己失联。
           *
           * 选择会持久化到凭证库：环境停了之后那些仓库会从 workspace/list 消失，
           * 但勾选状态要留着，下次它起来还接着守。
           */
          watch === null
            ? h('div', { className: 'dcnb-muted', style: { fontSize: 11.5, padding: '6px 0' } }, '读取中…')
            : watch.candidates.length === 0
              ? h('div', { className: 'dcnb-muted', style: { fontSize: 11.5, padding: '6px 0' } }, '没有可守护的仓库')
              : h(
                  'div',
                  { className: 'dcnb-list' },
                  watch.candidates.map((entry) => {
                    const on = selectedRepos.includes(entry.repo)
                    const space = (spaces ?? []).find((item) => item.slug === entry.repo)
                    const url = addressOf(space)
                    return h(
                      'div',
                      {
                        key: entry.repo,
                        className: 'dcnb-regrow',
                        style: { cursor: entry.locked === true ? 'default' : 'pointer', opacity: entry.locked === true ? 0.65 : 1 },
                        onClick: () => {
                          if (entry.locked === true || busy !== null) return
                          void saveWatch(on
                            ? selectedRepos.filter((repo) => repo !== entry.repo)
                            : [...selectedRepos, entry.repo])
                        },
                      },
                      h('input', {
                        type: 'checkbox',
                        checked: on || entry.locked === true,
                        disabled: entry.locked === true || busy !== null,
                        onChange: () => {},
                        style: { flex: '0 0 auto', cursor: entry.locked === true ? 'default' : 'pointer' },
                      }),
                      h('span', { className: 'dcnb-regrow-name' }, entry.repo),
                      entry.locked === true
                        ? h('span', { className: 'dcnb-tag', style: { fontSize: 9.5 } }, '必守')
                        : null,
                      h('span', { className: 'dcnb-regrow-meta' }, url ?? (entry.status === 'running' ? '—' : entry.status ?? '已停止')),
                      url === null
                        ? null
                        : h(
                            'button',
                            {
                              className: 'dcnb-btn',
                              onClick: (event) => { event.stopPropagation(); void copy(url, entry.repo) },
                              style: { fontSize: 11, padding: '3px 10px' },
                            },
                            copied === entry.repo ? '已复制' : '复制',
                          ),
                    )
                  }),
                ),
        ),
        /* ---------------- 巡检统计 ---------------- */
        state !== null && state.error === undefined
          ? h(
              'div',
              { className: 'dcnb-row', style: { gap: 14, fontSize: 11, color: 'var(--dsw-alias-label-secondary)', marginTop: 6 } },
              h('span', null, `累计检查 ${state.checks ?? 0}`),
              h('span', null, `更新 ${state.changes ?? 0}`),
              h('span', null, `跳过 ${state.skipped ?? 0}（未重建）`),
              state?.lastRun?.at === undefined || state?.lastRun?.at === null
                ? null
                : h('span', null, `上次 ${new Date(state.lastRun.at).toLocaleTimeString()}`),
            )
          : null,

        note === null ? null : h(Banner, { tone: 'ok' }, note),
      )
    }


    function CloudGatewayTab({ status }) {
      const [org, setOrg] = useState('')
      /**
       * 可选组织清单。`null` = 还在加载，`[]` = 加载失败或确实没有组织。
       *
       * 失败时**不**挡住接入：下拉退化成「只能手填」的输入框，用户照样能开通。
       * 组织选择只是省事的入口，不该成为新的阻塞点。
       */
      const [orgs, setOrgs] = useState(null)
      const [orgsError, setOrgsError] = useState(null)
      const [orgManual, setOrgManual] = useState(false)
      const [name, setName] = useState('')
      const [selectedModels, setSelectedModels] = useState(['deepseek-v4.1-flash'])
      const [port, setPort] = useState('8794')
      // 核数默认 2（2 核 4G）：这个环境只跑一个转发进程，别按平台默认档开。
      const [cpus, setCpus] = useState('2')
      const [route, setRoute] = useState('cnb-gateway')
      /**
       * 路由名是否由用户手工改过。
       *
       * 没改过时，选哪个组织就自动把路由名同步成 `cnb-<org>` —— 这正是多组织
       * 不互相覆盖的关键。一旦用户自己动过，就不再自动改，避免把手工命名冲掉。
       */
      const [routeManual, setRouteManual] = useState(false)
      const [makeDefault, setMakeDefault] = useState(true)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)
      const [note, setNote] = useState(null)
      const [result, setResult] = useState(null)
      const [state, setState] = useState(null)
      const [check, setCheck] = useState(null)
      const [checking, setChecking] = useState(false)
      const [scaffold, setScaffold] = useState(null)

      const loadState = useCallback(async () => {
        try {
          setState(await callApi('cloud.state', {}))
        } catch {
          setState(null)
        }
      }, [])

      useEffect(() => { void loadState() }, [loadState])

      /**
       * 拉一次可选组织。
       *
       * 成功且当前没选任何组织时，**自动选第一个** —— 后台 `provisionGateway`
       * 在没给 `org` 时本来就会用「账号第一个组织」，所以这个默认值与真实行为
       * 一致，不会造成「显示的」和「实际用的」不一样。
       */
      const loadOrgs = useCallback(async () => {
        try {
          const found = await callApi('cloud.orgs', {})
          const items = Array.isArray(found?.items) ? found.items : []
          setOrgs(items)
          setOrgsError(found?.ok === false ? (found.reason ?? '读取组织列表失败') : null)
          /**
           * 自动选中第一个，但**不覆盖**用户已经选过的值。
           *
           * 只在「当前为空」或「当前值已经不在清单里」时改：
           *   · 空 → 补上默认（与后台「不给 org 就用账号第一个」的行为一致）；
           *   · 不在清单里 → 多半是切换了账户，旧组织不属于新账号，必须换掉，
           *     否则提交后后台报一个看不懂的 404/10009。
           */
          setOrg((current) => {
            const chosen = current.trim()
            if (chosen === '') return items.length > 0 ? items[0].slug : ''
            if (items.length > 0 && !items.some((item) => item.slug === chosen)) return items[0].slug
            return current
          })
        } catch (orgError) {
          setOrgs([])
          setOrgsError(orgError.message)
        }
      }, [])

      useEffect(() => { void loadOrgs() }, [loadOrgs])

      /**
       * 账户变了就重拉组织清单。
       *
       * 不同账户属于不同组织，沿用上一份清单会让用户在一个自己没权限的
       * 组织里建仓库。`accountId` 是唯一稳定的身份标识（昵称可能重复）。
       */
      const accountId = status?.account?.accountId ?? null
      useEffect(() => {
        if (accountId === null) return
        setOrgs(null)
        setOrgsError(null)
        void loadOrgs()
      }, [accountId, loadOrgs])

      /**
       * 组织变了就同步路由名：`<org>` → `cnb-<org>`。
       *
       * 这是**多组织互不覆盖**的关键一步。所有组织都写 `cnb-gateway` 时，
       * `llm-pi-ai.providers` 里只有一个槽位，导入第二个就把第一个顶掉。
       * 让路由名跟着组织走，每个组织各占一个条目，模型选择器里能同时看到
       * `cnb-yvkongzhuimeng` 和 `cnb-catboy98`。
       *
       * 用户手工改过路由名后就不再自动同步 —— 那可能是他在对接别的路由。
       */
      useEffect(() => {
        if (routeManual) return
        const chosen = org.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '')
        if (chosen === '') return
        const derived = `cnb-${chosen}`
        setRoute(/^[a-z][a-z0-9-]*$/.test(derived) ? derived : 'cnb-gateway')
      }, [org, routeManual])

      const provision = useCallback(async () => {
        setBusy(true)
        setError(null)
        setNote(null)
        setCheck(null)
        setResult(null)
        try {
          const selectedCpus = cpus.trim() ? cpuValue(cpus) : 2
          if (selectedCpus === null) throw new Error('请填写 0.5C 或 1–64 的整数核数')
          const payload = {
            ...(org.trim() === '' ? {} : { org: org.trim() }),
            ...(name.trim() === '' ? {} : { name: name.trim() }),
            models: selectedModels,
            port: Number(port) || 8794,
            cpus: selectedCpus,
            route: route.trim() || 'cnb-gateway',
            makeDefault,
          }
          const outcome = await callApi('cloud.provision', payload)
          setResult(outcome)
          setCheck(outcome.verify ?? null)
          if (outcome.ready) setNote(`模型接入已就绪：${outcome.harvest.url}`)
          else setError('链路没有完全打通，展开下面的步骤看卡在哪一步。')
          await loadState()
        } catch (provisionError) {
          setError(provisionError.message)
          await loadState()
        } finally {
          setBusy(false)
        }
      }, [cpus, loadState, makeDefault, selectedModels, name, org, port, route])

      // 环境重建后地址会变，所以「重新采集」是一个常用按钮而不是兜底。
      const harvest = useCallback(async () => {
        setBusy(true)
        setError(null)
        setNote(null)
        try {
          const found = await callApi('cloud.harvest', {
            repo: result?.repo ?? state?.repo ?? '',
            ...(result?.harvest?.sn === undefined ? {} : { sn: result.harvest.sn }),
          })
          if (found.ok) setNote(`已采集到 ${found.url}`)
          else setError(`还没有就绪标记：${found.reason}`)
          await loadState()
        } catch (harvestError) {
          setError(harvestError.message)
        } finally {
          setBusy(false)
        }
      }, [loadState, result, state])

      const verify = useCallback(async () => {
        setChecking(true)
        setBusy(true)
        setCheck(null)
        try {
          setCheck(await callApi('cloud.verify', { ...(selectedModels.length === 0 ? {} : { model: selectedModels[0] }) }))
        } catch (verifyError) {
          setCheck({ ok: false, reason: verifyError.message })
        } finally {
          setChecking(false)
          setBusy(false)
        }
      }, [selectedModels])

      const preview = useCallback(async () => {
        setBusy(true)
        try {
          setScaffold(await callApi('cloud.scaffold', {
            port: Number(port) || 8794,
            models: selectedModels,
          }))
        } catch (previewError) {
          setError(previewError.message)
        } finally {
          setBusy(false)
        }
      }, [selectedModels, port])

      if (!status?.loggedIn) return h(Banner, { tone: 'error' }, '请先在「账号」页扫码登录 CNB')

      const steps = result?.steps ?? state?.steps ?? []
      const definition = state?.stepsDefinition ?? []
      const stepOf = (id) => steps.find((step) => step.id === id) ?? null

      return h(
        React.Fragment,
        null,
        error === null ? null : h(Banner, null, error),
        note === null ? null : h(Banner, { tone: 'ok' }, note),

        h(
          Card,
          {
            /**
             * 标题放大到 17px。
             *
             * Card 默认 h2 是 13px，和下面每张小卡的标题同级，看不出这是本页的
             * 主入口。这里单独覆盖，强调「点这里开始」。
             */
            title: h('span', { style: { fontSize: 17, fontWeight: 700, letterSpacing: '.01em' } }, '一键接入模型到 dsh'),
          },
          /**
           * 组织列表读不到时把原因摆出来。
           *
           * 不弹错误横幅：下拉已经退回手填，接入流程没断。这条提示只是解释
           * 「为什么这里是输入框而不是选择框」，同时提供重试入口 —— 常见原因是
           * 令牌缺 `group-resource:r`，用户补权限后点一下就能拿到清单。
           */
          orgsError === null
            ? null
            : h('p', { className: 'dcnb-muted', style: { margin: '0 0 8px', fontSize: 11 } },
                `读取组织列表失败（${orgsError}），已退回手动填写。`,
                orgs !== null && orgs.length === 0
                  ? h('span', { onClick: () => { setOrgs(null); setOrgsError(null); void loadOrgs() }, style: { marginLeft: 6, cursor: 'pointer', textDecoration: 'underline' } }, '重试')
                  : null,
              ),
          h(
            'div',
            { className: 'dcnb-grid', style: { marginBottom: 10 } },
            /**
             * 组织：下拉选择，不再手填。
             *
             * 三种状态各自有明确出路：
             *   · 加载中      → 下拉禁用，标签说「读取中…」；
             *   · 拿到清单    → 下拉列出 `slug`（带角色/名称），自动选中第一个；
             *   · 读不到/为空 → 自动退回手填输入框，并说明原因，不挡住开通。
             *
             * 「手填」这个出路必须保留：令牌可能缺少读组织列表的权限（会话路径
             * 下也可能失败），而用户照样有权在自己知道名字的组织里建仓库。
             */
            h('label', { className: 'dcnb-muted' }, orgs === null
              ? '组织（读取中…）'
              : Array.isArray(orgs) && orgs.length > 0 && !orgManual
                ? '组织'
                : '组织',
            h('br'),
              orgs === null
                ? h('select', { className: 'dcnb-select', disabled: true, style: { width: '100%' } },
                    h('option', null, '读取组织中…'))
                : Array.isArray(orgs) && orgs.length > 0 && !orgManual
                  ? h('select', {
                      className: 'dcnb-select',
                      value: org,
                      onChange: (event) => {
                        if (event.target.value === '__manual__') { setOrgManual(true); setOrg(''); return }
                        setOrg(event.target.value)
                      },
                      style: { width: '100%' },
                    },
                      ...orgs.map((item) => h('option', { key: item.slug, value: item.slug },
                        `${item.slug}${item.role === null || item.role === undefined ? '' : `（${item.role}）`}`)),
                      h('option', { value: '__manual__' }, '手动输入其他组织…'),
                    )
                  : h('input', {
                      className: 'dcnb-input',
                      value: org,
                      onChange: (event) => setOrg(event.target.value),
                      placeholder: 'your-org',
                      style: { width: '100%' },
                    }),
            ),
            h('label', { className: 'dcnb-muted' }, '仓库名（留空＝自动）', h('br'),
              h('input', { className: 'dcnb-input', value: name, onChange: (event) => setName(event.target.value), placeholder: 'dsh-gateway-…', style: { width: '100%' } })),
            h('label', { className: 'dcnb-muted' }, '接入端口', h('br'),
              h('input', { className: 'dcnb-input', value: port, onChange: (event) => setPort(event.target.value), style: { width: '100%' } })),
            h('label', { className: 'dcnb-muted' }, '核数（内存 = 核数 × 2G）', h('br'),
              h('input', { className: 'dcnb-input', value: cpus, onChange: (event) => setCpus(event.target.value), placeholder: '2', title: '默认 2 核 4G，可输入 0.5C 或 1–64 的整数', style: { width: '100%' } }),
              cpuValue(cpus) === 0.5 ? h('span', null, halfCoreHint) : null),
          ),
          /**
           * 标签行 + 全选/清空。
           *
           * 逐个人工勾选模型太慢，而「全都接进来」是常见需求。两个按钮都按
           * 当前清单实时算 —— 清单增删模型时不用改这里。
           */
          h(
            'div',
            { className: 'dcnb-row', style: { gap: 8, marginBottom: 2 } },
            h('label', { className: 'dcnb-muted' }, '模型（勾选，会逐个写进 provider）'),
            h('span', { className: 'dcnb-spacer' }),
            h(
              'button',
              {
                className: 'dcnb-btn',
                style: { fontSize: 11, padding: '3px 10px' },
                disabled: (state?.modelChoices ?? []).length === 0,
                onClick: () => setSelectedModels((state?.modelChoices ?? []).map((item) => item.id)),
              },
              '全选',
            ),
            h(
              'button',
              {
                className: 'dcnb-btn',
                style: { fontSize: 11, padding: '3px 10px' },
                disabled: selectedModels.length === 0,
                onClick: () => setSelectedModels([]),
              },
              '清空',
            ),
            h(
              'span',
              { className: 'dcnb-muted', style: { fontSize: 11 } },
              `已选 ${selectedModels.length} / ${(state?.modelChoices ?? []).length}`,
            ),
          ),
          /**
           * 多选清单，替掉原来的裸文本框。
           *
           * 文本框那版要用户自己记得模型 id 并保证逗号分隔正确 —— 拼错一个
           * 就只是少一个模型可用，界面上完全看不出来。这里直接列清单，
           * 顺带把单价标出来 —— 每个模型都是有代价的，不该让人误以为有免费的。
           */
          h(
            'div',
            {
              style: {
                display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))',
                gap: 6, margin: '6px 0 10px',
              },
            },
            ((state === null || state.modelChoices === undefined) ? [] : state.modelChoices).map((item) =>
              h(
                'label',
                {
                  key: item.id,
                  title: item.note ?? item.id,
                  style: {
                    display: 'flex', alignItems: 'center', gap: 6, padding: '5px 8px',
                    borderRadius: 8, cursor: 'pointer', fontSize: 12,
                    border: '1px solid var(--dsw-alias-border-l1)',
                    background: selectedModels.includes(item.id)
                      ? 'var(--dsw-alias-bg-base)'
                      : 'transparent',
                  },
                },
                h('input', {
                  type: 'checkbox',
                  checked: selectedModels.includes(item.id),
                  onChange: (event) => {
                    setSelectedModels((current) => (event.target.checked
                      ? [...current, item.id]
                      : current.filter((id) => id !== item.id)))
                  },
                }),
                /** 品牌图标：放在复选框后面、模型名前面，一眼看出是哪家的模型。 */
                h(BrandIcon, { brand: item.brand, size: 16 }),
                h('span', { style: { flex: 1, minWidth: 0, overflowWrap: 'anywhere' } },
                  item.label ?? item.id,
                  item.contextWindow ? h('span', {
                    className: 'dcnb-muted', style: { display: 'block', fontSize: 11, marginTop: 2 },
                  }, [item.contextWindow.toLocaleString() + ' tokens',
                    item.defaultEffort?.toUpperCase(), item.vision ? '图片' : null,
                    item.promoRate ? '限免 ' + item.promoRate : item.note].filter(Boolean).join(' · ')) : null,
                ),
                // 倍率来自 CNB 面板，未列出的档位显示「—」。
                item.rate === null || item.rate === undefined
                  ? h('span', { className: 'dcnb-muted', style: { fontSize: 10 } }, '—')
                  : h('span', {
                      className: 'dcnb-muted',
                      style: { fontSize: 10, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' },
                    }, item.rate),
              )),
          ),
          selectedModels.length === 0
            ? h('p', { className: 'dcnb-muted', style: { margin: '0 0 10px', fontSize: 11, color: 'var(--dsw-alias-label-warning, #b45309)' } },
                '至少勾一个模型，否则 provider 里没有任何可选模型。')
            : null,
          h('label', { className: 'dcnb-muted' }, 'provider 路由名（每个组织各一个，互不覆盖）'),
          h('input', {
            className: 'dcnb-input',
            value: route,
            onChange: (event) => { setRouteManual(true); setRoute(event.target.value) },
            style: { width: '100%', marginBottom: 4 },
          }),
          /**
           * 说清这次接入会落到哪个槽位，以及同名会不会覆盖已有组织。
           *
           * 用户最怕的就是「我又导入了一个，结果前一个不见了」。把判据直接写在
           * 界面上：同一个路由名 = 同一个槽位 = 覆盖。
           */
          h('p', { className: 'dcnb-muted', style: { margin: '0 0 10px', fontSize: 11 } },
            (() => {
              const occupied = (state?.gateways ?? []).find((g) => g.route === route)
              if (occupied === undefined) {
                return `将新建 provider 路由「${route}」。不同组织用不同路由名，就能同时保留。`
              }
              if (occupied.org === org.trim()) return `「${occupied.org}」已接入，本次会更新它（不会新增条目）。`
              return `⚠ 路由「${route}」已被组织「${occupied.org}」占用，继续会覆盖它。换一个路由名即可两者并存。`
            })(),
          ),
          h(
            'div',
            { className: 'dcnb-row' },
            h('label', { className: 'dcnb-row', style: { gap: 6 } },
              h('input', { type: 'checkbox', checked: makeDefault, onChange: (event) => setMakeDefault(event.target.checked) }),
              h('span', { className: 'dcnb-muted' }, '设为 dsh 默认模型'),
            ),
            h('span', { className: 'dcnb-spacer' }),
            h('button', { className: 'dcnb-btn', disabled: busy, onClick: preview, title: '只生成不写盘，先看会往仓库里放什么' }, '预览脚手架'),
            h(
              'button',
              {
                className: 'dcnb-btn',
                'data-tone': 'blue',
                disabled: busy,
                onClick: provision,
              },
              busy && !checking ? '正在开通…' : '一键开通',
            ),
          ),
        ),

        /**
         * 已接入的组织网关一览。
         *
         * 多组织支持之后，「我现在到底接了几个、分别是谁」必须一眼可见，
         * 否则用户没法判断第二个组织是接上了还是把第一个覆盖了。每一行都给出
         * 路由名、组织、地址、模型数与 key 引用，并提供「切到它」——
         * 切换即把它设为默认模型所在的 provider。
         */
        !Array.isArray(state?.gateways) || state.gateways.length === 0
          ? null
          : h(Card, { title: `已接入的组织网关（${state.gateways.length}）` },
              h('div', { className: 'dcnb-list' },
                state.gateways.map((gateway) => h('div', { key: gateway.route, className: 'dcnb-item' },
                  h('span', { className: 'dcnb-tag', 'data-tone': gateway.active ? 'ok' : undefined },
                    gateway.active ? '当前' : '已接入'),
                  h('div', { className: 'dcnb-main' },
                    h('div', { className: 'dcnb-title' }, `${gateway.org} · ${gateway.route}`),
                    h('div', { className: 'dcnb-mono', style: { marginTop: 4 } },
                      `${gateway.baseURL} · ${gateway.models.length} 个模型 · ${gateway.apiKeyEnv}`),
                  ),
                  gateway.active
                    ? null
                    : h('button', {
                        className: 'dcnb-btn',
                        disabled: busy,
                        title: '把它设为默认模型所在的 provider',
                        onClick: async () => {
                          setBusy(true)
                          setError(null)
                          try {
                            await callApi('cloud.use', { route: gateway.route })
                            await loadState()
                            setNote(`已切到 ${gateway.org} 的网关`)
                          } catch (useError) {
                            setError(useError.message)
                          } finally {
                            setBusy(false)
                          }
                        },
                      }, '切到这个'),
                )),
              ),
            ),

        // 进度：每一步都带自己的状态与证据，卡住时能直接看出是哪一环。
        definition.length === 0 && steps.length === 0
          ? null
          : h(
              Card,
              { title: '开通进度' },
              h(
                'div',
                { className: 'dcnb-list' },
                (steps.length > 0 ? steps.map((step) => ({ id: step.id, label: definition.find((row) => row.id === step.id)?.label ?? step.id, step })) : definition.map((row) => ({ id: row.id, label: row.label, step: null })))
                  .map((row) => h(
                    'div',
                    { key: row.id, className: 'dcnb-item' },
                    h('span', { className: 'dcnb-tag', 'data-tone': row.step === null ? undefined : row.step.state === 'ok' ? 'ok' : 'err' },
                      row.step === null ? '待执行' : row.step.state === 'ok' ? '完成' : '失败'),
                    h('div', { className: 'dcnb-main' },
                      h('div', { className: 'dcnb-title' }, row.label),
                      row.step === null || row.step.detail === null || row.step.detail === undefined
                        ? null
                        : h('div', { className: 'dcnb-mono', style: { marginTop: 4 } }, summarizeDetail(row.step.detail)),
                    ),
                  )),
              ),
            ),

        result === null ? null : h(
          Card,
          { title: '结果' },
          h(
            'dl',
            { className: 'dcnb-kv' },
            h('dt', null, '仓库'), h('dd', { className: 'dcnb-mono' }, result.repo),
            h('dt', null, '对外地址'), h('dd', { className: 'dcnb-mono' }, result.harvest?.url ?? '—'),
            h('dt', null, '模型'), h('dd', { className: 'dcnb-mono' }, (result.harvest?.models ?? []).join(', ') || '—'),
            h('dt', null, 'provider'), h('dd', { className: 'dcnb-mono' }, `${result.provider?.route ?? route}${result.provider?.written ? '（已写入）' : result.provider?.overridden ? '（由 --patch 层接管）' : '（未写入）'}`),
            h('dt', null, '凭证引用'), h('dd', { className: 'dcnb-mono' }, result.provider?.apiKeyEnv ?? '—'),
          ),
          h(
            'div',
            { className: 'dcnb-row', style: { marginTop: 10 } },
            h('button', { className: 'dcnb-btn', disabled: busy, onClick: harvest }, '重新采集'),
          ),
          result.provider?.snippet === undefined
            ? null
            : h(
                'details',
                { style: { marginTop: 10 } },
                h('summary', { className: 'dcnb-muted', style: { cursor: 'pointer' } }, '由更高优先级层接管，展开可并入的片段'),
                h('pre', { className: 'dcnb-mono', style: { margin: '8px 0 0', padding: 10, borderRadius: 8, overflow: 'auto', maxHeight: 320, background: 'var(--dsw-alias-bg-base)', border: '1px solid var(--dsw-alias-border-l1)' } }, result.provider.snippet),
              ),
        ),

        scaffold === null ? null : h(
          Card,
          { title: '脚手架预览', extra: h('span', { className: 'dcnb-muted' }, `key ${String(scaffold.key).slice(0, 12)}…`) },
          h('div', { className: 'dcnb-list' },
            scaffold.files.map((file) => h('div', { key: file.path, className: 'dcnb-row' },
              h('span', { className: 'dcnb-mono', style: { flex: 1 } }, file.path),
              h('span', { className: 'dcnb-muted' }, `${file.bytes} B`),
            ))),
          h('pre', { className: 'dcnb-mono', style: { margin: '10px 0 0', padding: 10, borderRadius: 8, overflow: 'auto', maxHeight: 260, background: 'var(--dsw-alias-bg-base)', border: '1px solid var(--dsw-alias-border-l1)' } }, scaffold.cnf),
        ),

        h(Card, {
          title: 'API 兼容性',
          extra: state?.connected || result?.harvest?.url
            ? h('button', { className: 'dcnb-btn', disabled: busy, onClick: verify,
                title: '向当前网关发一次真实请求，可能消耗 AI 额度' }, checking ? '测试中…' : '测试当前网关')
            : null,
        },
          check === null
            ? null
            : h(Banner, { tone: check.ok ? 'ok' : 'error' },
                check.ok
                  ? `${check.model} 回复「${String(check.reply ?? '').slice(0, 40)}」`
                  : [check.label ?? '校验失败', check.kind === 'fingerprint' ? null : check.reason, check.fix]
                      .filter(Boolean).join(' · '),
                Number.isFinite(check.elapsedMs) ? h('span', { className: 'dcnb-muted' }, ` · 校验耗时 ${check.elapsedMs} ms`) : null),
          h('dl', { className: 'dcnb-kv' },
            h('dt', null, '接口'), h('dd', { className: 'dcnb-mono' }, 'POST /v1/chat/completions'),
            h('dt', null, '流式'), h('dd', null, '收到内容后立即转发。停止生成时，网关会取消上游请求。'),
            h('dt', null, '非流式'), h('dd', null, '合并分片后返回完整回复，保留工具调用、结束原因和上游提供的用量。')),
          h('details', { style: { marginTop: 10 } },
            h('summary', { className: 'dcnb-muted', style: { cursor: 'pointer' } }, '调用失败时如何处理'),
            h('dl', { className: 'dcnb-kv', style: { marginTop: 10 } },
              h('dt', null, '11128 / 11288'), h('dd', null, 'CNB 未批准当前调用渠道。请使用 CNB 支持的接入方式，或联系组织管理员确认权限。'),
              h('dt', null, '11133'), h('dd', null, '请检查图片格式、消息内容和输出长度上限。'),
              h('dt', null, '11148'), h('dd', null, '请检查工具结果是否与对应的调用 ID 匹配。'),
              h('dt', null, '429'), h('dd', null, '请求过于频繁。请按上游返回的 Retry-After 等待后再试。'))),
        ),
      )
    }

    /** 一句话概括一步的证据，避免把整段 JSON 摊在面板上。 */
    function summarizeDetail(detail) {
      if (typeof detail === 'string') return detail
      if (detail === null || typeof detail !== 'object') return String(detail)
      if (typeof detail.url === 'string') return detail.url
      if (typeof detail.repo === 'string') return detail.repo
      if (typeof detail.reason === 'string') return detail.reason
      if (typeof detail.label === 'string') return `${detail.label}${detail.fix ? ` · ${detail.fix}` : ''}`
      if (typeof detail.sn === 'string') return detail.sn
      if (typeof detail.route === 'string') return `${detail.route} → ${detail.baseURL ?? ''}`
      if (Array.isArray(detail.tail)) return detail.tail.slice(-2).join(' / ')
      return JSON.stringify(detail).slice(0, 200)
    }

    // ------------------------------------------------------- NPC 回复的轻量 Markdown

    /**
     * 把行内的 `code`、**粗体** 拆成文本与元素。
     * 只认这两种最常见的行内语法，认不出就原样当文本，不做 HTML 注入。
     */
    function renderNpcInline(text) {
      const source = String(text ?? '')
      const out = []
      const pattern = /(`[^`\n]+`|\*\*[^*\n]+\*\*)/g
      let last = 0
      let match
      let key = 0
      while ((match = pattern.exec(source)) !== null) {
        if (match.index > last) out.push(source.slice(last, match.index))
        const token = match[0]
        if (token.startsWith('`')) {
          out.push(h('code', { key: `c${key += 1}`, className: 'dcnb-md-code' }, token.slice(1, -1)))
        } else {
          out.push(h('strong', { key: `b${key += 1}` }, token.slice(2, -2)))
        }
        last = match.index + token.length
      }
      if (last < source.length) out.push(source.slice(last))
      return out
    }

    /**
     * 把 NPC 的 Markdown 回复渲染成清晰的排版：标题、列表、代码块、粗体、行内代码、分隔线、引用。
     * 只做保守的子集解析（覆盖 NPC 实际输出），其余原样作为段落文本。
     */
    function renderNpcMarkdown(markdown) {
      const lines = String(markdown ?? '').replace(/\r\n?/g, '\n').split('\n')
      const blocks = []
      let paragraph = []
      let list = null
      let quote = []
      const flushParagraph = () => {
        if (paragraph.length > 0) {
          blocks.push(h('p', { key: `p${blocks.length}`, className: 'dcnb-md-p' }, renderNpcInline(paragraph.join('\n'))))
        }
        paragraph = []
      }
      const flushList = () => {
        if (list !== null && list.items.length > 0) {
          blocks.push(h(list.ordered ? 'ol' : 'ul', { key: `l${blocks.length}`, className: 'dcnb-md-list' },
            list.items.map((item, index) => h('li', { key: index }, renderNpcInline(item)))))
        }
        list = null
      }
      const flushQuote = () => {
        if (quote.length > 0) {
          blocks.push(h('blockquote', { key: `q${blocks.length}`, className: 'dcnb-md-quote' }, renderNpcInline(quote.join('\n'))))
        }
        quote = []
      }
      const flushAll = () => { flushParagraph(); flushList(); flushQuote() }

      let i = 0
      while (i < lines.length) {
        const line = lines[i]
        const trimmed = line.trim()
        if (trimmed.startsWith('```')) {
          flushAll()
          const code = []
          i += 1
          while (i < lines.length && !lines[i].trim().startsWith('```')) {
            code.push(lines[i])
            i += 1
          }
          blocks.push(h('pre', { key: `pre${blocks.length}`, className: 'dcnb-md-pre' }, code.join('\n')))
          i += 1
          continue
        }
        if (trimmed === '') { flushAll(); i += 1; continue }
        const heading = /^(#{1,4})\s+(.*)$/.exec(trimmed)
        if (heading !== null) {
          flushAll()
          blocks.push(h(`h${Math.min(6, heading[1].length + 1)}`, {
            key: `h${blocks.length}`, className: 'dcnb-md-head', 'data-level': String(heading[1].length),
          }, renderNpcInline(heading[2])))
          i += 1
          continue
        }
        if (/^[-*_]{3,}$/.test(trimmed)) {
          flushAll()
          blocks.push(h('hr', { key: `hr${blocks.length}`, className: 'dcnb-md-hr' }))
          i += 1
          continue
        }
        // 单独一行、整行都是粗体的小标题（如 `**1. DSH 运行环境 + 入口地址管理**`）当作四级标题。
        const boldHeading = /^\*\*([^*]+)\*\*$/.exec(trimmed)
        if (boldHeading !== null && trimmed.length <= 40) {
          flushAll()
          blocks.push(h('h5', { key: `sh${blocks.length}`, className: 'dcnb-md-sub' }, renderNpcInline(boldHeading[1])))
          i += 1
          continue
        }
        const bullet = /^[-*+]\s+(.*)$/.exec(line)
        const ordered = /^(\d+)[.)]\s+(.*)$/.exec(line)
        if (bullet !== null || ordered !== null) {
          flushParagraph(); flushQuote()
          const isOrdered = ordered !== null
          if (list === null || list.ordered !== isOrdered) { flushList(); list = { ordered: isOrdered, items: [] } }
          list.items.push(isOrdered ? ordered[2] : bullet[1])
          i += 1
          continue
        }
        const quoted = /^>\s?(.*)$/.exec(line)
        if (quoted !== null) {
          flushParagraph(); flushList()
          quote.push(quoted[1])
          i += 1
          continue
        }
        flushList(); flushQuote()
        paragraph.push(trimmed)
        i += 1
      }
      flushAll()
      return blocks.length > 0 ? blocks : [h('p', { key: 'empty', className: 'dcnb-md-p' }, '')]
    }

    /** `HH:MM:SS`（来自日志）→ `HH:MM`；认不出返回空串。 */
    function npcClock(at) {
      const match = /^(\d{2}:\d{2})/.exec(String(at ?? ''))
      return match === null ? '' : match[1]
    }

    /** 渲染一轮执行：轮次标题 + 该轮的动作（中文说明 + 可展开的命令原文）。 */
    function renderNpcTurn(turn, options = {}) {
      const { isLast = false, hasReply = false, live = false } = options
      const lastProgress = turn.thinking.length > 0 ? turn.thinking[turn.thinking.length - 1] : null
      const finalReplyTurn = isLast && hasReply
      const stateText = finalReplyTurn
        ? '最终回复'
        : (turn.acts.length > 0
          ? `${turn.acts.length} 个操作`
          : (lastProgress?.text ?? (live ? '思考中…' : '思考完成')))
      const head = h('div', { className: 'dcnb-turn-head' },
        h('span', { className: 'dcnb-turn-no' }, `第 ${turn.turn} 轮`),
        h('span', null, stateText),
        npcClock(turn.at) !== '' ? h('span', { className: 'dcnb-turn-at' }, npcClock(turn.at)) : null)
      const acts = turn.acts.length === 0
        ? null
        : h('div', { className: 'dcnb-turn-acts' },
            turn.acts.map((message, actIndex) => {
              const failedTag = message.ok === false
                ? h('span', { className: 'dcnb-tag', 'data-tone': 'err', style: { marginLeft: 6 } }, `失败（退出码 ${message.code ?? '?'}）`)
                : null
              const command = typeof message.command === 'string' && message.command !== ''
                ? h('details', { className: 'dcnb-act-cmd' },
                    h('summary', null, '命令原文'),
                    h('pre', null, message.command))
                : null
              return h('div', {
                key: `a${actIndex}`, className: 'dcnb-act', 'data-ok': message.ok === false ? 'false' : undefined,
              },
              h('span', { className: 'dcnb-act-mark' }),
              h('div', { className: 'dcnb-act-main' },
                h('div', { className: 'dcnb-act-text' }, message.text, failedTag),
                command))
            }))
      return h('div', {
        key: `t${turn.turn}`, className: 'dcnb-turn', 'data-final': finalReplyTurn ? 'true' : undefined,
      }, head, acts)
    }

    function npcIsLive(item) {
      return ['queued', 'running', 'unknown'].includes(item?.status)
    }

    function npcAwaitingReply(item) {
      return item?.awaitingReply === true
    }

    /**
     * NPC 标签页：选择 NPC、仓库并直接填写任务要求派活（免密，不绑定 Issue）。
     * 任务提交后由 Host 持久化记录，页面轮询任务状态、当前阶段与结果输出。
     */
    function NpcTab({ status, ui, updateUi }) {
      const persisted = (ui && ui.npc) || {}
      const [npcs, setNpcs] = useState(null)
      const [roleStats, setRoleStats] = useState(null)
      const [npcQuery, setNpcQuery] = useState('')
      const [repos, setRepos] = useState(null)
      const [repo, setRepo] = useState(typeof persisted.repo === 'string' ? persisted.repo : '')
      const [npcSlug, setNpcSlug] = useState(typeof persisted.npcSlug === 'string' ? persisted.npcSlug : '')
      const [npcRole, setNpcRole] = useState(typeof persisted.npcRole === 'string' ? persisted.npcRole : '')
      const [prompt, setPrompt] = useState(typeof persisted.prompt === 'string' ? persisted.prompt : '')
      const [selectedTaskId, setSelectedTaskId] = useState(typeof persisted.selectedTaskId === 'string' ? persisted.selectedTaskId : '')
      const [tasks, setTasks] = useState(null)
      const [busy, setBusy] = useState(false)
      const [refreshing, setRefreshing] = useState(false)
      const [error, setError] = useState(null)

      const updateNpc = useCallback((patch) => {
        if (typeof updateUi === 'function') updateUi('npc', patch)
      }, [updateUi])

      const searchNpcs = useCallback(async () => {
        try {
          const data = await callApi('npc.search', npcQuery.trim() === '' ? {} : { key: npcQuery.trim() })
          setNpcs(data.items ?? [])
          setRoleStats(data.roleStats ?? null)
        } catch {
          setNpcs([])
        }
      }, [npcQuery])

      useEffect(() => {
        let alive = true
        void callApi('npc.search', {})
          .then((data) => {
            if (!alive) return
            setNpcs(data.items ?? [])
            setRoleStats(data.roleStats ?? null)
          })
          .catch(() => { if (alive) setNpcs([]) })
        void callApi('repos.list', {})
          .then((data) => { if (alive) setRepos(data.items ?? []) })
          .catch(() => { if (alive) setRepos([]) })
        return () => { alive = false }
      }, [])

      const selection = useRef(selectedTaskId)
      const resultPanel = useRef(null)
      const [request, setRequest] = useState(null)
      const [pollError, setPollError] = useState('')
      const chooseTask = useCallback(id => {
        selection.current = id
        setSelectedTaskId(id)
        updateNpc({ selectedTaskId: id })
      }, [updateNpc])
      const showResult = () => window.requestAnimationFrame(() => resultPanel.current?.scrollIntoView({ block: 'start' }))
      const selectTask = id => {
        chooseTask(id)
        setRequest({ id })
        showResult()
      }
      const refresh = () => setRequest({ id: selection.current, force: true })

      // 列表本身已带完整结果。只维护一个快照，不让旧详情覆盖新状态。
      useEffect(() => {
        if (!status?.loggedIn) return
        let alive = true
        let timer
        const filter = repo.trim() ? { repo: repo.trim() } : {}
        const applySnapshot = items => {
          setTasks(items)
          if (!items.some(item => item.id === selection.current)) {
            const next = items.find(npcIsLive) ?? items[0]
            if (selection.current !== (next?.id ?? '')) chooseTask(next?.id ?? '')
          }
        }
        async function poll(first = false) {
          if (!alive) return
          if (!first && document.hidden) { timer = window.setTimeout(poll, 2500); return }
          let delay = 5000
          try {
            if (first) {
              setRefreshing(true)
              const cached = await callApi('npc.tasks', { ...filter, refresh: false })
              if (!alive) return
              applySnapshot(cached.items ?? [])
              if (!cached.items?.length) { setPollError(''); return }
            }
            const data = await callApi('npc.tasks', {
              ...filter, refresh: true, selectedId: selection.current,
              force: first && request?.force === true && request.id === selection.current,
            })
            if (!alive) return
            const items = data.items ?? []
            applySnapshot(items)
            setPollError('')
            if (items.some(npcIsLive)) delay = 2500
            else if (!items.some(npcAwaitingReply)) return
          } catch (failure) {
            if (alive) setPollError('刷新任务失败，5 秒后重试。' + failure.message)
            if (alive && first) { timer = window.setTimeout(() => poll(true), delay); return }
          } finally {
            if (alive) setRefreshing(false)
          }
          if (alive) timer = window.setTimeout(poll, delay)
        }
        void poll(true)
        return () => { alive = false; window.clearTimeout(timer) }
      }, [repo, request, chooseTask, status?.loggedIn])

      async function dispatch() {
        setBusy(true); setError(null)
        try {
          const started = await callApi('npc.dispatch', { repo, npcSlug, npcRole, prompt: prompt.trim() })
          const item = started.task ?? started
          setTasks(current => [item, ...(current ?? []).filter(row => row.id !== item.id)])
          selectTask(item.id)
        } catch (failure) {
          setError(failure.message)
        } finally {
          setBusy(false)
        }
      }

      async function changeTask(op, id) {
        setError(null)
        try {
          await callApi('npc.' + op, { id })
          setRequest({ id })
        } catch (failure) {
          setError(failure.message)
        }
      }

      if (!status?.loggedIn) return h(Banner, { tone: 'error' }, '请先在「账号」页扫码登录 CNB')

      const selectedNpc = (npcs ?? []).find((entry) => String(entry.slug ?? entry.name) === npcSlug) ?? null
      const roles = selectedNpc?.roles ?? []
      const repoOptions = (repos ?? []).map((item) => ({ value: item.slug ?? item.name, label: item.slug ?? item.name }))
      const statusLabel = (value) => ({
        queued: '排队中', running: '执行中', succeeded: '已完成', failed: '失败', canceled: '已取消', unknown: '状态未知',
      })[value] ?? value
      const statusTone = (value) => ({
        queued: 'warn', running: 'warn', succeeded: 'ok', failed: 'err', canceled: 'warn', unknown: 'warn',
      })[value] ?? 'warn'
      const stageLabel = (value) => ({
        pending: '等待', running: '执行中', success: '成功', error: '失败', canceled: '已取消', skipped: '跳过',
      })[value] ?? value
      const npcStageName = (stage) => {
        if (!stage) return ''
        const id = String(stage.id ?? '').toLowerCase()
        const name = String(stage.name ?? '')
        if (id === 'prepare') return '准备运行环境'
        if (id === 'stage-0' || /^stage-\d+$/.test(id) || /npc/i.test(name)) return 'NPC 执行任务'
        if (id === 'beforeend') return '收尾处理'
        if (id === 'debugdetection') return '调试检测'
        if (id === 'end') return '结束清理'
        return name || stage.id || '执行中'
      }
      const npcLastMessage = (item) => {
        const messages = Array.isArray(item?.result?.messages) ? item.result.messages : []
        for (let i = messages.length - 1; i >= 0; i -= 1) {
          const message = messages[i]
          if (message && message.kind !== 'reply' && typeof message.text === 'string' && message.text.trim() !== '') {
            return message.text.trim()
          }
        }
        return ''
      }
      const npcWhen = (iso) => {
        if (typeof iso !== 'string' || iso === '') return ''
        const date = new Date(iso)
        if (Number.isNaN(date.getTime())) return ''
        return date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
      }
      /**
       * 把扁平的中文进度消息按轮次重新分组，渲染成「开始 → 第 N 轮（动作）→ …」的过程。
       * 没有轮次的消息（NPC 已启动等）放进启动行。
       */
      const npcFlow = (messages) => {
        const start = []
        const turns = []
        for (const message of messages) {
          if (!message || typeof message.text !== 'string' || message.text.trim() === '') continue
          const turnNo = Number(message.turn)
          if (!Number.isFinite(turnNo) || turnNo <= 0) { start.push(message); continue }
          let bucket = turns.find((item) => item.turn === turnNo)
          if (bucket === undefined) {
            bucket = { turn: turnNo, at: '', acts: [], thinking: [] }
            turns.push(bucket)
          }
          if (bucket.at === '' && typeof message.at === 'string') bucket.at = message.at
          if (message.kind === 'tool') bucket.acts.push(message)
          else bucket.thinking.push(message)
        }
        turns.sort((a, b) => a.turn - b.turn)
        return { start, turns }
      }
      /** 列表项上的「最新进度」：优先最后一条动作（中文动作说明），否则最后一条进度。 */
      const npcListHint = (item) => {
        const messages = Array.isArray(item?.result?.messages) ? item.result.messages : []
        for (let i = messages.length - 1; i >= 0; i -= 1) {
          const message = messages[i]
          if (message && message.kind === 'tool' && typeof message.text === 'string' && message.text.trim() !== '') return message.text.trim()
        }
        return npcLastMessage(item)
      }
      const npcCommandCount = (item) => {
        const commands = item?.result?.commands
        if (Array.isArray(commands) && commands.length > 0) return commands.length
        const messages = Array.isArray(item?.result?.messages) ? item.result.messages : []
        return messages.filter((message) => message && message.kind === 'tool').length
      }
      const npcTurnCount = (item) => {
        const turns = Number(item?.result?.turns)
        if (Number.isFinite(turns) && turns > 0) return Math.floor(turns)
        const messages = Array.isArray(item?.result?.messages) ? item.result.messages : []
        const set = new Set(messages.map((message) => Number(message?.turn)).filter((value) => Number.isFinite(value) && value > 0))
        return set.size
      }
      const activeDetail = (tasks ?? []).find(item => item.id === selectedTaskId) ?? null
      const activePercent = typeof activeDetail?.percent === 'number' ? Math.max(0, Math.min(100, activeDetail.percent)) : 0
      const progressTone = activeDetail?.status === 'failed' ? 'err' : (activeDetail?.status === 'succeeded' ? undefined : 'warn')
      const activeResult = activeDetail?.result ?? {}
      const activeMessages = Array.isArray(activeResult.messages)
        ? activeResult.messages.filter((message) => message && message.kind !== 'reply')
        : []
      const activeReply = typeof activeResult.reply === 'string' && activeResult.reply.trim() !== '' ? activeResult.reply : null
      const activeDraft = !activeReply && typeof activeResult.draft === 'string' && activeResult.draft.trim() !== '' ? activeResult.draft : null
      const activeReplyNote = typeof activeResult.replyNote === 'string' && activeResult.replyNote.trim() !== '' ? activeResult.replyNote : null
      const activeFlow = npcFlow(activeMessages)
      const activeTurnCount = npcTurnCount(activeDetail)
      const activeCommandCount = npcCommandCount(activeDetail)
      const activeDurationMs = (() => {
        if (npcIsLive(activeDetail)) {
          const elapsed = Date.parse(activeDetail.updatedAt) - Date.parse(activeDetail.createdAt)
          if (elapsed > 0) return elapsed
        }
        const stages = Array.isArray(activeDetail?.stages) ? activeDetail.stages : []
        const sum = stages.reduce((total, stage) => total + (typeof stage?.durationMs === 'number' && stage.durationMs > 0 ? stage.durationMs : 0), 0)
        if (sum > 0) return sum
        const start = Date.parse(activeDetail?.createdAt ?? '')
        const end = Date.parse(activeDetail?.finishedAt ?? '')
        if (Number.isFinite(start) && Number.isFinite(end) && end >= start) return end - start
        return null
      })()
      const activeHeadline = (typeof activeDetail?.prompt === 'string' && activeDetail.prompt.trim() !== '')
        ? activeDetail.prompt.trim()
        : (activeDetail?.title || activeDetail?.npc || activeDetail?.id || '')
      const activeIsLive = npcIsLive(activeDetail)
      const awaiting = npcAwaitingReply(activeDetail)
      const latest = activeDetail && (activeDetail.pollError ? '暂时无法更新，请查看详情'
        : activeIsLive ? npcListHint(activeDetail) || npcStageName(activeDetail.currentStage) || '等待平台返回进度'
        : activeDetail.error || activeReply || (awaiting ? '正在补取最终回复…' : activeResult.summary) || activeHeadline)

      return h(
        React.Fragment,
        null,
        error === null ? null : h(Banner, null, error),
        pollError ? h(Banner, null, pollError) : null,
        activeDetail ? h('button', { type: 'button', className: 'dcnb-npc-latest', onClick: showResult },
          h('span', { role: 'status', className: 'dcnb-tag', 'data-tone': statusTone(activeDetail.status) },
            statusLabel(activeDetail.status) + ' · ' + activePercent + '%'),
          h('span', { className: 'dcnb-task-title' }, latest),
          h('span', { className: 'dcnb-link' }, '查看进度与结果 ↓')) : null,

        h(
          Card,
          { title: '派 NPC 干活（免密，不依赖 Issue）' },
          h(
            'p',
            { className: 'dcnb-muted', style: { margin: '0 0 12px', lineHeight: 1.7, fontSize: 11.5 } },
            '选一个 NPC、选仓库并写下要求，它在后台运行。页面会自动刷新',
            h('strong', null, '执行进度'),
            '与',
            h('strong', null, '结果输出'),
            '，不再需要创建或绑定 Issue。',
          ),
          h(
            'div',
            { className: 'dcnb-npcgrid' },
            h(
              'div',
              { className: 'dcnb-npcrow' },
              h('label', { className: 'dcnb-npclabel' }, 'NPC',
                h(ComboBox, {
                  value: npcSlug,
                  onChange: (next) => {
                    setNpcSlug(next)
                    setNpcRole('')
                    updateNpc({ npcSlug: next, npcRole: '' })
                    const found = (npcs ?? []).find((entry) => String(entry.slug ?? entry.name) === next)
                    setRoleStats(found?.roleStats ?? roleStats)
                  },
                  placeholder: npcs === null ? '读取中…' : (npcs.length === 0 ? '没有可用的 NPC' : '选择 NPC'),
                  options: (npcs ?? []).map((entry) => ({
                    value: String(entry.slug ?? entry.name),
                    label: String(entry.slug ?? entry.name),
                    hint: entry.slogan ?? '',
                  })),
                })),
              h('label', { className: 'dcnb-npclabel' }, '角色（可选）',
                h(ComboBox, {
                  value: npcRole,
                  onChange: (next) => { setNpcRole(next); updateNpc({ npcRole: next }) },
                  disabled: roles.length === 0,
                  placeholder: roles.length === 0 ? '该 NPC 无角色细分' : '默认角色',
                  options: roles.map((role) => {
                    const stat = roleStats?.[role] ?? selectedNpc?.roleStats?.[role] ?? null
                    return {
                      value: role,
                      label: role,
                      hint: stat
                        ? `${stat.tps ?? '—'} tps · ${stat.price === null || stat.price === undefined ? '—' : `~¥${stat.price}/MTok`}${stat.vip ? ' · VIP' : ''}`
                        : '',
                    }
                  }),
                })),
            ),
            h(
              'div',
              { className: 'dcnb-npcrow' },
              h('label', { className: 'dcnb-npclabel' }, '仓库',
                h(ComboBox, {
                  value: repo,
                  onChange: (next) => { setRepo(next); setTasks(null); setRequest(null); updateNpc({ repo: next }) },
                  placeholder: repos === null ? '读取中…' : (repos.length === 0 ? '没有可用仓库' : '选择仓库'),
                  options: repoOptions,
                })),
              h('label', { className: 'dcnb-npclabel' }, '找不到？搜其他 NPC',
                h('input', {
                  className: 'dcnb-input',
                  placeholder: '输入关键词搜 NPC，回车或点搜索',
                  value: npcQuery,
                  onChange: (event) => setNpcQuery(event.target.value),
                  onKeyDown: (event) => { if (event.key === 'Enter') void searchNpcs() },
                  style: { width: '100%' },
                }),
                h('button', { className: 'dcnb-btn', type: 'button', onClick: () => void searchNpcs() }, '搜索')),
            ),
          ),
          h('label', { className: 'dcnb-npclabel', style: { marginBottom: 10 } }, '任务要求',
            h('textarea', {
              className: 'dcnb-input',
              rows: 4,
              placeholder: '描述要 NPC 完成的事情，例如：修复登录页的 XSS 并补充单元测试',
              value: prompt,
              onChange: (event) => { setPrompt(event.target.value); updateNpc({ prompt: event.target.value }) },
              style: { width: '100%', resize: 'vertical' },
            })),
          h(
            'div',
            { className: 'dcnb-row' },
            h('button', {
              className: 'dcnb-btn',
              'data-tone': 'blue',
              disabled: busy || npcSlug === '' || repo === '' || prompt.trim() === '',
              onClick: () => void dispatch(),
            }, busy ? '派发中…' : '派发任务'),
            h('span', { className: 'dcnb-spacer' }),
            h('span', { className: 'dcnb-muted', style: { fontSize: 11 } }, '免密直派 · 自动跟踪进度与结果'),
          ),
        ),

        activeDetail === null ? null : h('div', { ref: resultPanel, style: { scrollMarginTop: 8 } },
            h(
              Card,
              {
                title: '进度与结果',
                extra: h('div', { className: 'dcnb-row', style: { gap: 6 } },
                  h('button', { className: 'dcnb-btn', disabled: refreshing, onClick: refresh }, refreshing ? '刷新中…' : '刷新结果'),
                  activeIsLive
                    ? h('button', { className: 'dcnb-btn', onClick: () => void changeTask('cancel', activeDetail.id) }, '取消任务')
                    : null,
                  h('button', { className: 'dcnb-btn', onClick: () => void changeTask('remove', activeDetail.id) }, '移除记录')),
              },
              h('div', { className: 'dcnb-npcd-head' },
                h('div', { className: 'dcnb-npcd-title' }, activeHeadline),
                h('span', { className: 'dcnb-tag', 'data-tone': statusTone(activeDetail.status) }, statusLabel(activeDetail.status)),
              ),
              h('div', { className: 'dcnb-npcd-sub' },
                h('span', null, activeDetail.repo || '—'),
                activeDetail.npc ? h('code', null, activeDetail.npc) : null,
                activeDetail.sn ? h('code', null, activeDetail.sn) : null,
                npcWhen(activeDetail.createdAt) !== '' ? h('span', null, `开始于 ${npcWhen(activeDetail.createdAt)}`) : null,
              ),
              h('div', { className: 'dcnb-npc-note', role: 'status' },
                activeIsLive ? '自动刷新中 · ' + (npcStageName(activeDetail.currentStage) || statusLabel(activeDetail.status))
                  : statusLabel(activeDetail.status) + (activeDetail.finishedAt ? ' · 结束于 ' + npcWhen(activeDetail.finishedAt) : ''),
                awaiting ? ' · 正在等待日志写入，将自动补取回复（最多 2 分钟）' : null),
              activeDetail.pollError ? h(Banner, null, activeDetail.pollError) : null,
              activeDetail.error
                ? h('div', { style: { marginTop: 10 } }, h(Banner, { tone: 'error' }, activeDetail.error))
                : null,
              h('div', { className: 'dcnb-npcd-stats' },
                activeTurnCount > 0 ? h('span', { className: 'dcnb-stat' }, h('b', null, String(activeTurnCount)), ' 轮') : null,
                activeCommandCount > 0 ? h('span', { className: 'dcnb-stat' }, h('b', null, String(activeCommandCount)), ' 个操作') : null,
                activeDurationMs !== null
                  ? h('span', { className: 'dcnb-stat' }, h('b', null, formatDuration(activeDurationMs)), activeIsLive ? ' 已用时' : ' 用时')
                  : null,
                h('span', { className: 'dcnb-stat' }, '进度 ', h('b', null, `${activePercent}%`)),
              ),
              h('div', { className: 'dcnb-progress', style: { marginBottom: 8 } },
                h('span', { 'data-tone': progressTone, style: { width: `${activePercent}%` } })),
              (activeDetail.stages ?? []).length === 0
                ? null
                : h('div', { className: 'dcnb-steps' },
                    activeDetail.stages.map((stage) => h('span', {
                      key: stage.id, className: 'dcnb-step-chip', 'data-state': stage.state, title: stage.name || stage.id,
                    },
                      h('i'),
                      h('span', null, npcStageName(stage) + ' · ' + stageLabel(stage.state)),
                      typeof stage.durationMs === 'number' && stage.durationMs > 0 ? h('em', null, formatDuration(stage.durationMs)) : null,
                    ))),
              h('div', { className: 'dcnb-npc-heading' }, '结果回复',
                h('span', { className: 'dcnb-muted' }, activeReply ? 'NPC 的最终回答' : activeDraft ? '部分回复' : '')),
              !activeReply && !awaiting && !activeDetail.error && activeResult.summary ? h('div', { className: 'dcnb-npc-note' }, activeResult.summary) : null,
              activeReply !== null
                ? h('div', { className: 'dcnb-reply-card' }, h('div', { className: 'dcnb-npc-reply' }, renderNpcMarkdown(activeReply)))
                : activeDraft !== null
                  ? h(React.Fragment, null,
                      h('div', { className: 'dcnb-reply-card', 'data-tone': 'draft' }, h('div', { className: 'dcnb-npc-reply' }, renderNpcMarkdown(activeDraft))),
                      h('p', { className: 'dcnb-npc-note', style: { marginTop: 8 } }, activeIsLive ? '正在输出，回复尚不完整。' : '任务已结束，仅获取到部分回复。'))
                  : h('p', { className: 'dcnb-npc-note' },
                      (awaiting ? '构建已完成，正在补取最终回复。' : activeReplyNote)
                        ?? (activeIsLive
                          ? 'NPC 正在执行任务，结束后会在这里显示它的最终回复。'
                          : (activeDetail.status === 'failed'
                            ? '任务失败，没有最终回复；请查看下方错误信息或原始日志。'
                            : (activeDetail.status === 'canceled'
                              ? '任务已取消，没有最终回复。'
                              : '任务已完成，但没有拿到 NPC 的最终回复；可刷新重试或查看原始日志。')))),
              h('div', { className: 'dcnb-npc-heading' }, '执行过程',
                h('span', { className: 'dcnb-muted' }, activeFlow.turns.length === 0
                  ? '阶段与操作记录'
                  : `${activeFlow.turns.length} 轮 · ${activeCommandCount} 个操作，按时间顺序`)),
              activeMessages.length === 0
                ? h('div', { className: 'dcnb-npc-note' },
                    activeIsLive
                      ? `任务正在${activeDetail.currentStage ? npcStageName(activeDetail.currentStage) : '执行'}，NPC 还没开始输出动作消息。`
                      : activeResult.output ? '未识别到操作步骤，可展开下方原始日志查看。' : '平台暂未提供操作记录，可打开流水线日志核对。')
                : h('div', { className: 'dcnb-flow' },
                    activeFlow.start.map((message, index) => h('div', { key: `s${index}`, className: 'dcnb-flow-start' },
                      h('i'),
                      h('span', null, message.text),
                      npcClock(message.at) !== '' ? h('span', { className: 'dcnb-turn-at' }, npcClock(message.at)) : null)),
                    activeFlow.turns.map((turn, turnIndex) => renderNpcTurn(turn, {
                      isLast: turnIndex === activeFlow.turns.length - 1,
                      hasReply: activeReply !== null || activeDraft !== null,
                      live: activeIsLive,
                    }))),
              activeDetail.result?.output
                ? h('details', { key: activeDetail.id, style: { marginTop: 10 } },
                    h('summary', { className: 'dcnb-muted', style: { fontSize: 11, cursor: 'pointer' } }, '查看原始日志（阶段日志尾部）'),
                    h('pre', { className: 'dcnb-output', style: { marginTop: 6 } }, activeDetail.result.output))
                : null,
              activeDetail.result?.pr
                ? h('p', { className: 'dcnb-muted', style: { fontSize: 11.5 } }, `关联 PR：#${activeDetail.result.pr.iid ?? '?'}（${activeDetail.result.pr.state ?? 'unknown'}）`)
                : null,
              activeDetail.buildUrl
                ? h('p', { style: { margin: '8px 0 0' } },
                    h('a', { className: 'dcnb-link', href: activeDetail.buildUrl, target: '_blank', rel: 'noreferrer' }, '打开流水线日志 ↗'))
                : null,
            ),
        ),
        h(
          Card,
          {
            title: `NPC 任务（${tasks === null ? '…' : tasks.length}）`,
            extra: h('button', {
              className: 'dcnb-btn',
              disabled: refreshing,
              onClick: refresh,
            }, refreshing ? '刷新中…' : '刷新列表'),
          },
          tasks !== null && tasks.length === 0
            ? h('div', { className: 'dcnb-empty' }, '还没有 NPC 任务；在上方选择 NPC、仓库并填写要求后派发。')
            : tasks === null
              ? h(Spinner, { label: '正在读取 NPC 任务…' })
              : h('div', { className: 'dcnb-task-list' },
                  tasks.map((item) => {
                    const percent = typeof item.percent === 'number' ? Math.max(0, Math.min(100, item.percent)) : 0
                    const tone = item.status === 'failed' ? 'err' : (item.status === 'succeeded' ? undefined : 'warn')
                    const hint = npcIsLive(item) ? npcListHint(item) : item.error || item.result?.reply || item.result?.summary || ''
                    const headline = (typeof item.prompt === 'string' && item.prompt.trim() !== '')
                      ? item.prompt.trim()
                      : (item.title || item.npc || item.id)
                    const metaParts = [item.repo]
                    if (item.npc && item.npc !== headline) metaParts.push(item.npc)
                    if (item.currentStage) metaParts.push(`当前阶段：${npcStageName(item.currentStage)}`)
                    if (item.sn) metaParts.push(item.sn)
                    return h('button', {
                      key: item.id,
                      type: 'button',
                      className: 'dcnb-task',
                      'data-selected': item.id === selectedTaskId ? 'true' : 'false',
                      onClick: () => selectTask(item.id),
                    },
                    h('div', { className: 'dcnb-task-head' },
                      h('span', { className: 'dcnb-tag', 'data-tone': statusTone(item.status) }, statusLabel(item.status)),
                      h('span', { className: 'dcnb-task-title', title: headline }, headline),
                      h('span', { className: 'dcnb-muted', style: { fontSize: 10.5 } }, `${percent}%`),
                    ),
                    h('div', { className: 'dcnb-progress' }, h('span', { 'data-tone': tone, style: { width: `${percent}%` } })),
                    h('div', { className: 'dcnb-task-meta' }, metaParts.join(' · ')),
                    hint === ''
                      ? null
                      : h('div', { className: 'dcnb-task-last' }, npcIsLive(item) ? '最新进度：' : '结果：', h('b', null, hint)),
                    )
                  }),
                ),
        ),

      )
    }

    function ProtectionTools({ label, items }) {
      const [open, setOpen] = useState(null)
      const available = items.filter(Boolean)
      const selected = available.find((item) => item.id === open)
      if (!available.length) return null
      return h('div', { className: 'dcnb-life-tools' },
        h('div', { className: 'dcnb-row', role: 'group', 'aria-label': label },
          available.map(({ id, title, hint, count }) =>
            h('button', {
              key: id, type: 'button', className: 'dcnb-btn', 'aria-expanded': open === id,
              'data-tone': open === id ? 'primary' : undefined, 'data-open': open === id,
              onClick: () => setOpen(open === id ? null : id),
            }, title, count ? ' (' + count + ')' : null, hint ? ' · ' + hint : null))),
        selected ? h('div', { className: 'dcnb-life-content', role: 'region', 'aria-label': selected.title },
          selected.render()) : null)
    }

    // 自愈按仓库设置，运行时长和心跳按实例显示。
    function KeepaliveTab({ status }) {
      const [data, setData] = useState(null)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)
      const [note, setNote] = useState(null)
      const [snippet, setSnippet] = useState(null)
      const [savingWatch, setSavingWatch] = useState(false)
      /**
       * 开发额度：**进来就自动读**，不再需要点按钮。
       *
       * 原来它有独立的「额度自动调配」按钮，点一下才加载 —— 但那个按钮
       * 只报告不执行，等于多一步点击换一份本来就该显示的信息。
       * 现在随页面加载，跟环境状态一起出现。
       */
      const [quota, setQuota] = useState(null)

      useEffect(() => {
        let alive = true
        void callApi('keepalive.autopilot', {})
          .then((result) => { if (alive && result?.plan) setQuota(result) })
          .catch(() => null)
        return () => { alive = false }
      }, [])

      const load = useCallback(async (probe) => {
        setBusy(true)
        setError(null)
        try {
          setData(await callApi('keepalive.status', { ...(probe === true ? { probe: true } : {}) }))
          setNote(probe === true ? '检测完成，请展开实例详情查看响应。' : null)
        } catch (loadError) {
          setError(loadError.message)
        } finally {
          setBusy(false)
        }
      }, [])

      useEffect(() => { void load(false) }, [load])

      // 一分钟一次刷新倒计时：数字要自己走，而不是停在打开页面那一刻。
      useEffect(() => {
        const timer = setInterval(() => { void load(false) }, 60_000)
        return () => clearInterval(timer)
      }, [load])

      const probe = useCallback(async () => {
        await load(true)
      }, [load])

      const watched = data?.selected ?? []
      const toggleWatch = async (repo) => {
        const on = watched.includes(repo)
        const next = on ? watched.filter((item) => item !== repo) : [...watched, repo]
        setSavingWatch(true)
        setError(null)
        try {
          const saved = await callApi('cloud.watchSet', { list: next })
          setData((prev) => ({ ...prev, selected: saved.list, watched: saved.watched }))
          setNote(on ? '已取消自愈' : '已开启自愈，正在巡检')
        } catch (error) {
          setError(error.message)
        } finally {
          setSavingWatch(false)
        }
      }

      const patrol = async () => {
        try {
          await callApi('cloud.patrol', {})
          setNote('已请求后台巡检，结果将在下次刷新时显示。')
        } catch (error) {
          setError(error.message)
        }
      }

      const generate = useCallback(async (repo, gateway) => {
        setBusy(true)
        setError(null)
        setSnippet(null)
        try {
          // 默认只生成片段：改别人的 .cnb.yml 是破坏性操作，不该悄悄发生。
          setSnippet(await callApi('keepalive.setup', { repo, port: gateway ? 8794 : 3080 }))
        } catch (setupError) {
          setError(setupError.message)
        } finally {
          setBusy(false)
        }
      }, [])

      if (!status?.loggedIn) return h(Banner, { tone: 'error' }, '请先在「账号」页扫码登录 CNB')

      const rows = data?.rows ?? []
      const guardedRepos = [...new Set([data?.gatewayRepo, ...watched].filter(Boolean))]
      const projects = new Map(guardedRepos.map((repo) => [repo, []]))
      for (const row of rows) {
        if (!projects.has(row.repo)) projects.set(row.repo, [])
        projects.get(row.repo).push(row)
      }
      const current = []
      const stopped = []
      for (const [repo, instances] of projects) {
        const live = instances.filter((row) => row.status === 'running')
        const active = live.length || guardedRepos.includes(repo)
        const group = active ? current : stopped
        group.push({ repo, instances, live })
      }

      function duration(hours) {
        const mins = Math.max(0, Math.round(hours * 60))
        return mins < 60 ? mins + ' 分钟' : Math.floor(mins / 60) + ' 小时 ' + mins % 60 + ' 分'
      }

      function dateLabel(value) {
        return new Date(value).toLocaleString('zh-CN', {
          month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
        })
      }

      function instanceView(row) {
        const urgent = row.remainingHours <= 1 || row.overnight?.imminent
        const percent = Math.min(100, Math.max(0, row.ageHours / 18 * 100))
        return h('div', { className: 'dcnb-life-instance', key: row.sn },
          h('div', { className: 'dcnb-row' },
            h('strong', null, '剩余 ' + duration(row.remainingHours)),
            h('span', { className: 'dcnb-spacer' }),
            h('span', { className: 'dcnb-muted' }, '18 小时上限 · ' + dateLabel(row.expiresAt))),
          h('div', { className: 'dcnb-meter', role: 'progressbar', 'aria-label': '已运行时长占比',
            'aria-valuenow': Math.round(percent) },
            h('span', { 'data-sev': urgent ? 'warning' : undefined, style: { width: percent + '%' } })),
          h('div', { className: 'dcnb-muted' }, '已运行 ' + duration(row.ageHours),
            row.heartbeat?.reachable == null ? '' : row.heartbeat.reachable
              ? ' · 心跳已响应 HTTP ' + row.heartbeat.status : ' · 心跳连接失败'),
          row.overnight?.active && (row.overnight.imminent || Date.parse(row.overnight.at) < Date.parse(row.expiresAt))
            ? h('div', { className: 'dcnb-life-warning' }, row.overnight.imminent
                ? '已进入凌晨回收时段，环境可能随时停止。'
                : dateLabel(row.overnight.at) + ' 起可能提前回收。') : null)
      }

      function instanceDetails(row) {
        return h('dl', { className: 'dcnb-kv', key: row.sn },
          h('dt', null, '实例编号'), h('dd', { className: 'dcnb-mono' }, row.sn),
          h('dt', null, '心跳地址'), h('dd', { className: 'dcnb-mono' }, row.previewUrl ?? '暂无心跳地址'),
          h('dt', null, '心跳检测'), h('dd', null, row.heartbeat?.note ?? '尚未检测'))
      }

      function projectView({ repo, instances, live }) {
        const gateway = !!repo && repo === data?.gatewayRepo
        const guarded = guardedRepos.includes(repo)
        const result = guarded && (gateway ? data.recovery : data.watched?.find((item) => item.repo === repo))
        const history = instances.filter((row) => row.status !== 'running')
        const label = live.length ? '运行中' : result?.status === 'starting' ? '启动中' :
          !instances.length ? '暂无实例' : '未运行'
        return h('section', { key: repo, className: 'dcnb-item' },
          h('div', { className: 'dcnb-main' },
            h('div', { className: 'dcnb-row' },
              h('div', { className: 'dcnb-title' },
                h('span', null, repo || '未知仓库'),
                h('span', { className: 'dcnb-tag', 'data-tone': live.length ? 'ok' : undefined }, label)),
              h('span', { className: 'dcnb-spacer' }),
              gateway ? h('span', { className: 'dcnb-tag', 'data-tone': 'ok' }, '云网关 · 自动保护') :
                h('button', { className: 'dcnb-btn dcnb-life-switch', role: 'switch', 'aria-checked': guarded,
                  'aria-label': repo + ' 地址自愈', disabled: busy || savingWatch || !repo,
                  onClick: () => void toggleWatch(repo) },
                  '地址自愈', h('span', { 'aria-hidden': true }), guarded ? '已开启' : '未开启')),
            live.map(instanceView),
            guarded ? h('div', { className: 'dcnb-life-result', role: 'status' },
              result?.error ? h(Banner, null, result.error) :
                h('span', null, result?.restarted && result?.url ? '已重启 · ' : '', result?.reason ?? '等待巡检'),
              result?.url ? h('div', { className: 'dcnb-mono' }, result.url) : null) : null,
            h(ProtectionTools, { label: (repo || '未知仓库') + ' 的操作', items: [
              live.length > 0 && {
                id: 'instance', title: '实例详情', count: live.length > 1 ? live.length : null,
                render: () => live.map(instanceDetails),
              },
              repo && {
                id: 'heartbeat', title: '外部心跳配置',
                render: () => h(React.Fragment, null,
                  h('p', null, '用于减少空闲回收。定时构建会消耗构建核时。请核对端口和已有的 crontab，再合并到 .cnb.yml。'),
                  h('button', { className: 'dcnb-btn', disabled: busy, onClick: () => generate(repo, gateway) }, '生成配置'),
                  snippet?.repo === repo ? h(React.Fragment, null,
                    h('button', { className: 'dcnb-btn', onClick: async () => {
                      try { await navigator.clipboard.writeText(snippet.yml); setNote('已复制心跳配置') }
                      catch { setError('复制失败，请手动复制配置') }
                    } }, '复制'),
                    h('pre', { className: 'dcnb-mono' }, snippet.yml)) : null),
              },
              history.length > 0 && {
                id: 'history', title: '实例记录', count: history.length,
                render: () => history.map((item) => h('div', { key: item.sn, className: 'dcnb-mono' },
                  item.sn, ' · ', item.status, ' · 运行 ', duration(item.ageHours))),
              },
            ] })))
      }

      const plan = quota?.plan
      const expiring = rows.filter((row) => row.status === 'running' && row.remainingHours <= 1).length
      return h('div', { className: 'dcnb-life' },
        h(Card, {
          title: '云环境保活',
          extra: h('span', { className: 'dcnb-muted' }, '每 ' + (data?.intervalMs ?? 300000) / 60000 + ' 分钟巡检',
            data?.lastCheck ? ' · 上次 ' + new Date(data.lastCheck).toLocaleTimeString('zh-CN') : ''),
        },
          h('div', { className: 'dcnb-list' },
            h('div', { className: 'dcnb-row dcnb-life-toolbar' },
              data ? h('span', { className: 'dcnb-muted' },
                '运行中 ' + data.running + ' 个环境 · 自愈已开启 ' + guardedRepos.length + ' 个仓库 · ',
                h('span', { className: expiring ? 'dcnb-life-warning' : undefined }, '1 小时内到期 ' + expiring + ' 个环境')) : null,
              h('span', { className: 'dcnb-spacer' }),
              h('button', { className: 'dcnb-btn', disabled: busy, onClick: () => load(false) }, busy ? '刷新中…' : '刷新'),
              h('button', { className: 'dcnb-btn', 'data-tone': 'primary', disabled: busy, onClick: patrol }, '立即巡检')),
            error || data?.lastError && !data?.recovery?.error ? h(Banner, null, error || data.lastError) : null,
            note ? h('div', { role: 'status', className: 'dcnb-muted' }, note) : null,
            data ? h(React.Fragment, null,
              h('div', { className: 'dcnb-muted' },
                '启用自愈后，环境停止时 DSH 会尝试重启并更新地址。请在环境外运行 DSH。重启消耗开发核时，手动停机前请关闭自愈。'),
              current.map(projectView),
              !current.length ? h('div', { className: 'dcnb-empty' }, stopped.length
                ? '当前没有运行中的环境。点击「未运行的仓库」即可开启自愈。' : '当前账号暂无云环境') : null,
            ) : !error ? h(Spinner, { label: '读取环境状态…' }) : null,
            h(ProtectionTools, { label: '环境管理', items: [
              stopped.length > 0 && {
                id: 'inactive', title: '未运行的仓库', count: stopped.length,
                render: () => stopped.map(projectView),
              },
              plan && quota.quota && {
                id: 'quota', title: '开发额度', hint: '剩余 ' + plan.remainingHours.toFixed(0) + ' 核时',
                render: () => h(React.Fragment, null,
                  h('p', null, '已用 ' + (quota.quota.devUsed / 3600).toFixed(1) + ' / ' + (quota.quota.devTotal / 3600).toFixed(0) + ' 核时'),
                  h('p', null, '按单台 ' + (plan.cpus ?? 2) + ' 核网关估算，每天消耗 ' + (plan.perEnvHours ?? 48) + ' 核时。',
                    plan.daysLeft == null ? '' : '预计还能运行 ' + plan.daysLeft.toFixed(1) + ' 天。',
                    '按 7 天计算，建议最多同时运行 ' + plan.maxEnvironments + ' 台。'),
                  h('p', null, plan.advice)),
              },
              {
                id: 'rules', title: '回收规则与心跳检测',
                render: () => h(React.Fragment, null,
                  h('p', null, '单次运行上限为 18 小时。运行超过 8 小时的环境可能在凌晨 4–6 点被回收。关闭 IDE 后，连续 10 分钟没有连接也可能触发空闲回收。'),
                  h('p', null, '心跳仅用于减少空闲回收。检测会请求各运行中实例的预览地址，结果显示在实例详情里。'),
                  h('button', { className: 'dcnb-btn', disabled: busy || !data?.running, onClick: probe }, '检测心跳')),
              },
            ] }))))
    }


    function MarketRepairForm({ row, onVerified }) {
      const [repair, setRepair] = useState(row.repair ?? null)
      const [feedback, setFeedback] = useState('')
      const [sending, setSending] = useState(false)
      const [error, setError] = useState(null)
      const [pollRun, setPollRun] = useState(0)
      const finished = ['verified', 'answered', 'failed', 'canceled'].includes(repair?.phase)

      useEffect(() => {
        let stopped = false
        let timer
        async function poll() {
          try {
            const next = await callApi('market.repair.status', { repo: row.repo })
            if (stopped) return
            setRepair(next)
            setError(null)
            if (next?.active) timer = window.setTimeout(poll, 3000)
            else if (next?.phase === 'verified') void onVerified(row.repo)
          } catch (failure) {
            if (stopped) return
            setError(failure.message)
            timer = window.setTimeout(poll, 6000)
          }
        }
        void poll()
        return () => { stopped = true; window.clearTimeout(timer) }
      }, [row.repo, pollRun, onVerified])

      async function submit(event, resume = false) {
        event.preventDefault()
        setError(null)
        setSending(true)
        try {
          const next = await callApi(resume ? 'market.repair.resume' : 'market.repair',
            { repo: row.repo, ...(resume ? {} : { feedback }) })
          setRepair(next)
          if (!resume) setFeedback('')
          setPollRun(run => run + 1)
        } catch (failure) {
          setError(failure.message)
        } finally {
          setSending(false)
        }
      }

      return h(React.Fragment, null,
        repair ? h('div', { className: 'dcnb-list', 'aria-live': 'polite', style: { marginBottom: 10 } },
          h(Banner, { tone: repair.phase === 'verified' ? 'ok' : repair.phase === 'failed' ? 'error' : 'warn' }, repair.message),
          repair.active ? h('progress', { value: repair.percent ?? 0, max: 100, 'aria-label': 'NPC 修复进度', style: { width: '100%' } }) : null,
          h('div', { className: 'dcnb-muted dcnb-mono' }, repair.branch),
          repair.feedback ? h('div', { style: { overflowWrap: 'anywhere' } }, '问题反馈 · ', repair.feedback) : null,
          repair.reply ? h('div', { style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, repair.reply) : null,
          h('div', { className: 'dcnb-row' },
            repair.canRecheck ? h('button', { className: 'dcnb-btn', disabled: sending, onClick: event => void submit(event, true) }, '重新跟踪原任务') : null,
            repair.npcBuildUrl ? h('a', { className: 'dcnb-link', href: repair.npcBuildUrl, target: '_blank', rel: 'noreferrer' }, 'NPC 日志 ↗') : null,
            repair.buildLogUrl ? h('a', { className: 'dcnb-link', href: repair.buildLogUrl, target: '_blank', rel: 'noreferrer' }, '部署验证日志 ↗') : null,
            repair.phase === 'verified' ? (row.urls ?? []).map(url =>
              h('a', { key: url, className: 'dcnb-link', href: url, target: '_blank', rel: 'noreferrer' }, '打开已验证的应用 ↗')) : null,
          ),
        ) : null,
        error ? h(Banner, { tone: 'error' }, error) : null,
        repair && !finished ?
          !repair.active ? h('button', { className: 'dcnb-btn', disabled: sending, onClick: event => void submit(event, true) }, '继续跟踪修复') : null
          : h('form', { onSubmit: event => void submit(event) },
            h('label', { className: 'dcnb-field' },
              h('span', null, repair ? '补充反馈' : '描述部署问题'),
              h('textarea', {
                className: 'dcnb-input', rows: 3, maxLength: 1800, value: feedback,
                placeholder: '例如网页报 502，数据库容器反复重启。请勿填写密钥或密码。',
                onChange: event => setFeedback(event.target.value),
                disabled: sending, style: { width: '100%', resize: 'vertical' },
              }),
            ),
            h('button', { type: 'submit', className: 'dcnb-btn', 'data-tone': 'primary', disabled: sending || !feedback.trim() },
              sending ? '正在提交…' : repair ? '发送补充反馈并修复' : '提交反馈并修复'),
          ),
      )
    }

    function MarketRepair({ deployments, preferredRepo, close, onVerified }) {
      const insertPoint = useRef(null)
      const [repo, setRepo] = useState(preferredRepo)
      const row = deployments.find(item => item.repo === repo) ?? deployments[0]
      useEffect(() => { insertPoint.current?.scrollIntoView({ block: 'nearest' }) }, [])
      return h('div', { ref: insertPoint },
        h(Card, {
          title: 'NPC 智能修复',
          extra: h('button', { className: 'dcnb-btn', onClick: close }, '收起'),
        },
          h('p', { className: 'dcnb-muted', style: { marginTop: 0 } }, 'DeepSeek V4.1 Flash · 使用部署仓库所属组织的 CNB 额度'),
          row ? h(React.Fragment, null,
            h('label', { className: 'dcnb-field' },
              h('span', null, '部署仓库'),
              h('select', { className: 'dcnb-select', value: row.repo, onChange: event => setRepo(event.target.value) },
                deployments.map(item => h('option', { key: item.repo, value: item.repo }, `${item.template ?? item.code} · ${item.repo}`)),
              ),
            ),
            h(MarketRepairForm, { key: row.repo, row, onVerified }),
          ) : h('div', { className: 'dcnb-muted' }, '当前账号没有可修复的模板部署仓库。建仓成功后，可在部署记录里反馈问题。'),
        ),
      )
    }

    function RepairSummary({ harvest }) {
      if (!harvest?.repairs?.length && !harvest?.unverifiedUrls?.length) return null
      return h('div', { className: 'dcnb-muted', style: { fontSize: 12, lineHeight: 1.7, marginTop: 6 } },
        harvest.repairs?.length ? h('div', null,
          h('span', { className: 'dcnb-tag', 'data-tone': harvest.ok ? 'ok' : 'warn' },
            harvest.ok ? '自动修复后检查通过' : '已尝试自动修复，未通过检查'),
          [...new Set(harvest.repairs)].map((action) => h('div', { key: action }, action))) : null,
        (harvest.unverifiedUrls ?? []).map((url) =>
          h('div', { key: url }, h('a', { className: 'dcnb-link', href: url, target: '_blank', rel: 'noreferrer' },
            '手动验证未确认的入口 ↗'))))
    }

    /**
     * 模板市场：从 Zeabur 的 1000+ 模板里挑一个，落到自己的 CNB 云仓库里跑起来。
     *
     * 这一页与「模型接入」是同一套编排的两副面孔：那边把 AI 网关跑进云环境，
     * 这边把用户的应用跑进云环境。共享的是「建仓库 → 内联构建写 `.cnb.yml` →
     * 云原生启动 → 读日志拿地址」这条链路，共用的是同一份登录态与同一个
     * CNB 客户端 —— 所以不需要用户再登录一次、也不会有第二个令牌。
     */
    function MarketTab({ status, ui, updateUi }) {
      const persisted = (ui && ui.market) || {}
      const [query, setQuery] = useState(typeof persisted.query === 'string' ? persisted.query : '')
      const [tag, setTag] = useState(typeof persisted.tag === 'string' && persisted.tag !== '' ? persisted.tag : 'all')
      const [page, setPage] = useState(typeof persisted.page === 'number' && persisted.page > 0 ? persisted.page : 1)
      const persistMarket = useCallback((patch) => { if (typeof updateUi === 'function') updateUi('market', patch) }, [updateUi])
      useEffect(() => { persistMarket({ query, tag, page }) }, [query, tag, page, persistMarket])
      const [listState, setListState] = useState({ status: 'loading', data: null, error: null })
      const [selected, setSelected] = useState(() => (
        typeof persisted.selectedCode === 'string' && persisted.selectedCode !== ''
          ? { code: persisted.selectedCode, name: persisted.selectedCode, icon: '', description: '' }
          : null
      ))
      useEffect(() => {
        if (typeof updateUi === 'function') updateUi('market', { selectedCode: selected?.code ?? '' })
      }, [selected?.code, updateUi])
      const detailRequest = useRef(0)
      /**
       * 图标加载失败的 code 集合。
       *
       * 上游图标链接实测约 95% 可用，剩下的会 404/403。失败一次就换成首字母
       * 圆点，并记住这个 code —— 否则每次重渲染都会重新请求那张坏图。
       */
      const [failedIcons, setFailedIcons] = useState(() => new Set())
      const [detail, setDetail] = useState(null)
      const [detailError, setDetailError] = useState(null)
      const [envInputs, setEnvInputs] = useState({})
      const [org, setOrg] = useState(typeof persisted.org === 'string' ? persisted.org : '')
      /**
       * 组织下拉：与「一键接入模型到 dsh」同一套数据源（`cloud.orgs`）。
       *
       *   · 读到清单 → 渲染 `<select>`，默认选中第一个（后台「不给 org 就用账号第一个」
       *     的行为一致，显示的与实际用的不会打架）；
       *   · 读不到/为空 → 退回输入框并说明原因，不挡住部署。
       * 另留「手动输入其他组织…」选项，方便给清单之外的组织建仓。
       */
      const [orgs, setOrgs] = useState(null)
      const [orgsError, setOrgsError] = useState(null)
      const [orgManual, setOrgManual] = useState(false)
      const [repoName, setRepoName] = useState(typeof persisted.repoName === 'string' ? persisted.repoName : '')
      const [cpus, setCpus] = useState(String(cpuValue(persisted.cpus) ?? 4))
      // Prefer the host's choices when available.
      const [cpuChoices, setCpuChoices] = useState(CPU_CHOICES_FALLBACK)
      const [keepalive, setKeepalive] = useState(typeof persisted.keepalive === 'string' && persisted.keepalive !== '' ? persisted.keepalive : '18h')
      const [previewOpen, setPreviewOpen] = useState(false)
      const [preview, setPreview] = useState(null)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)
      const [note, setNote] = useState(null)
      const [result, setResult] = useState(null)
      const [book, setBook] = useState(null)
      const [refreshing, setRefreshing] = useState(null)
      useEffect(() => {
        if (typeof updateUi === 'function') updateUi('market', { org, repoName, cpus, keepalive })
      }, [org, repoName, cpus, keepalive, updateUi])

      const [repairPanel, setRepairPanel] = useState(null)
      const owner = status?.vault?.activeId ?? status?.user?.username
      const openRepair = (repo = '') => setRepairPanel({ repo, owner })

      const loadList = useCallback(async (input) => {
        setListState((previous) => ({ status: 'loading', data: previous.data, error: null }))
        try {
          const data = await callApi('market.list', input)
          setListState({ status: 'ready', data, error: null })
        } catch (listError) {
          setListState({ status: 'error', data: null, error: listError.message })
        }
      }, [])

      const loadBook = useCallback(async () => {
        try {
          const history = await callApi('market.deployments')
          setBook(history)
          return history
        } catch {
          setBook(null)
          return null
        }
      }, [owner])
      const onRepairVerified = useCallback(async (repo) => {
        const history = await loadBook()
        const row = history?.items?.find(item => item.repo === repo)
        if (row) setResult(previous => previous?.repo === repo ? row : previous)
      }, [loadBook])

      useEffect(() => {
        // 输入停下来再查：每敲一个字都打一次接口没有意义，也没有必要让搜索框卡顿。
        const timer = window.setTimeout(() => { void loadList({ q: query, tag, page, pageSize: 36 }) }, query === '' ? 0 : 260)
        return () => window.clearTimeout(timer)
      }, [loadList, query, tag, page])

      // 恢复上次选中的模板详情（退出再进入界面时保持同一选中项）
      useEffect(() => {
        const code = typeof persisted.selectedCode === 'string' ? persisted.selectedCode : ''
        if (code === '' || selected !== null) return undefined
        let alive = true
        void callApi('market.detail', { code })
          .then((detailData) => {
            if (!alive) return
            setSelected({ code: detailData.code, name: detailData.name, icon: detailData.icon ?? '', description: detailData.description ?? '' })
            setDetail(detailData)
            setDetailError(null)
          })
          .catch(() => {})
        return () => { alive = false }
      }, [persisted.selectedCode])

      useEffect(() => { void loadBook() }, [loadBook])

      /**
       * 校正档位：成功则用 Host 给的清单覆盖内置兜底，失败则**保持兜底不变**。
       *
       * 之前这里 catch 里写的是 `setCpuChoices(null)`，而那正是"一直都在读取中"
       * 的直接原因：Host 端旧版本没有注册这个 op，接口回 `未知操作：market.cpus`，
       * 于是 null 被永久写回，UI 一直显示"核数范围由 CNB 平台决定，读取中…"。
       * 接口失败不该比没有接口更糟 —— 常量兜底继续生效就够用了。
       */
      useEffect(() => {
        let alive = true
        callApi('market.cpus', {})
          .then((payload) => {
            const next = Array.isArray(payload?.choices) ? payload.choices : null
            if (alive && next !== null && next.length > 0) setCpuChoices(next)
          })
          .catch(() => { /* 保留 CPU_CHOICES_FALLBACK，不把 UI 打成读取中 */ })
        return () => { alive = false }
      }, [])

      /**
       * 拉一次可选组织（与「一键接入模型到 dsh」共用 op，不另起接口）。
       *
       * 自动选中第一个但不覆盖用户已选的值；读取失败时退回手填输入框。
       */
      const loadOrgs = useCallback(async () => {
        try {
          const found = await callApi('cloud.orgs', {})
          const items = Array.isArray(found?.items) ? found.items : []
          setOrgs(items)
          setOrgsError(found?.ok === false ? (found.reason ?? '读取组织列表失败') : null)
          setOrg((current) => {
            const chosen = current.trim()
            if (chosen === '') return items.length > 0 ? items[0].slug : ''
            if (items.length > 0 && !items.some((item) => item.slug === chosen)) return items[0].slug
            return current
          })
        } catch (failure) {
          setOrgs([])
          setOrgsError(failure.message)
        }
      }, [])
      useEffect(() => { void loadOrgs() }, [loadOrgs])

      /**
       * 档位的最终来源：详情自带的 > Host 校正过的 > 内置兜底。
       *
       * `cpuChoices` 的初值就是数组（不是 null），所以这里要兼容「数组」与
       * 「接口返回的整包对象」两种形状 —— 早先只取 `?.choices` 时，初值那份
       * 兜底会被算成 undefined，等于白给。
       */
      const choices = Array.isArray(detail?.cpus?.choices) && detail.cpus.choices.length > 0
        ? detail.cpus.choices
        : Array.isArray(cpuChoices)
          ? cpuChoices
          : (cpuChoices?.choices ?? CPU_CHOICES_FALLBACK)

      // 选中一个模板：清掉上一个的输入与结果，然后拉详情。
      const select = useCallback(async (row) => {
        const request = ++detailRequest.current
        setSelected(row)
        setDetail(null)
        setDetailError(null)
        setResult(null)
        setError(null)
        setNote(null)
        setPreview(null)
        setPreviewOpen(false)
        setEnvInputs({})
        setRepoName('')
        try {
          const next = await callApi('market.detail', { code: row.code })
          if (request === detailRequest.current) setDetail(next)
        } catch (detailFailure) {
          if (request === detailRequest.current) setDetailError(detailFailure.message)
        }
      }, [])

      const refreshCatalog = useCallback(async () => {
        setBusy(true)
        setError(null)
        setNote(null)
        try {
          const data = await callApi('market.list', { q: query, tag, page: 1, pageSize: 36, refresh: true })
          setListState({ status: 'ready', data, error: null })
          setPage(1)
          const fresh = data.refreshed
          if (fresh?.ok) setNote(`目录已更新：${fresh.count} 个模板（共 ${fresh.total} 条）。`)
          else setError(`回源失败：${fresh?.reason ?? '未知原因'}。仍在使用插件自带的目录快照。`)
        } catch (refreshError) {
          setError(refreshError.message)
        } finally {
          setBusy(false)
        }
      }, [loadList, page, query, tag])

      const showPlan = useCallback(async () => {
        if (selected === null) return
        setBusy(true)
        setError(null)
        try {
          const planned = await callApi('market.plan', {
            code: selected.code,
            cpus: cpuValue(cpus) ?? 4,
            keepalive: keepalive.trim() || '18h',
            env: envInputs,
          })
          setPreview(planned)
          setPreviewOpen(true)
        } catch (planError) {
          setError(planError.message)
        } finally {
          setBusy(false)
        }
      }, [cpus, envInputs, keepalive, selected])

      const deploy = useCallback(async () => {
        if (selected === null) return
        setBusy(true)
        setError(null)
        setNote(null)
        setResult(null)
        try {
          /** 部署是长任务（40 秒~几分钟），走后台 + 轮询，避免 60 秒超时。 */
          const outcome = await callApiJob('market.deploy', {
            code: selected.code,
            ...(org.trim() === '' ? {} : { org: org.trim() }),
            ...(repoName.trim() === '' ? {} : { name: repoName.trim() }),
            cpus: cpuValue(cpus) ?? 4,
            keepalive: keepalive.trim() || '18h',
            env: envInputs,
          })
          setResult(outcome)
          if (outcome.ready && outcome.harvest?.serviceOnly) setNote('容器已运行。该服务没有网页入口，请在云环境内连接。')
          else if (!outcome.ready) setError(outcome.harvest?.reason ?? '未确认部署结果，请查看构建日志。')
          else if (outcome.failures?.length) setError('网页已响应，部分容器未能启动。请检查构建日志。')
          else if (outcome.dsh?.url) setNote('DSH Agent 已部署，免 token 登录链接已生成')
          else setNote(`已部署：${outcome.urls?.[0] ?? outcome.repo}`)
          await loadBook()
        } catch (deployError) {
          setError(deployError.message)
          await loadBook()
        } finally {
          setBusy(false)
        }
      }, [cpus, envInputs, keepalive, loadBook, org, repoName, selected])

      const refreshOne = useCallback(async (row) => {
        setRefreshing(row.repo)
        setError(null)
        setNote(null)
        try {
          const found = await callApiJob('market.refresh', { repo: row.repo, ...(row.sn === undefined || row.sn === null ? {} : { sn: row.sn }), waitMs: 20000 })
          setResult((previous) => previous?.repo === row.repo
            ? {
                ...previous,
                ready: found.ok,
                urls: found.urls ?? [],
                harvest: found,
                ...(found.dsh && typeof found.dsh === 'object'
                  ? { dsh: { ...(previous.dsh ?? {}), ...found.dsh } }
                  : {}),
              }
            : previous)
          if (found.ok) {
            if (found.dsh && typeof found.dsh === 'object') setNote('DSH Agent 地址已刷新')
            else setNote(`${row.repo}：${found.serviceOnly ? '容器已运行，无网页入口' : found.urls[0]}`)
          }
          else setError(`${row.repo}：${found.reason}`)
          await loadBook()
        } catch (refreshError) {
          setError(refreshError.message)
        } finally {
          setRefreshing(null)
        }
      }, [loadBook])

      if (!status?.loggedIn) return h(Banner, { tone: 'error' }, '请先在「账号」页扫码登录 CNB')

      const rows = listState.data?.items ?? []
      const tags = listState.data?.tags ?? []
      const total = listState.data?.total ?? 0
      const pages = listState.data?.pages ?? 1
      const dshDetail = detail !== null && detail.dsh === true
      const dshMeta = dshDetail && detail.dshMeta && typeof detail.dshMeta === 'object' ? detail.dshMeta : {}
      const dshModels = Array.isArray(dshMeta.models) ? dshMeta.models : []

      return h(
        React.Fragment,
        null,
        error === null ? null : h(Banner, null, error),
        note === null ? null : h(Banner, { tone: 'ok' }, note),
        repairPanel && repairPanel.owner === owner ? h(MarketRepair, {
          key: String(owner) + '/' + repairPanel.repo,
          deployments: (book?.items ?? []).filter(row => row.canRepair),
          preferredRepo: repairPanel.repo,
          close: () => setRepairPanel(null),
          onVerified: onRepairVerified,
        }) : null,

        h(
          Card,
          {
            title: '模板市场',
            extra: h(
              'span',
              { className: 'dcnb-muted', style: { fontSize: 11.5 } },
              `匹配 ${total} 条 · 目录 ${listState.data?.catalogTotal ?? '—'} 条`,
            ),
          },
          h(
            'div',
            { className: 'dcnb-row', style: { marginBottom: 10 } },
            h('input', {
              className: 'dcnb-input',
              placeholder: '搜模板名、标签或描述：n8n / wordpress / ai / 数据库…',
              value: query,
              onChange: (event) => { setQuery(event.target.value); setPage(1) },
            }),
            h('button', { className: 'dcnb-btn', disabled: busy, onClick: () => openRepair(result?.repo) }, 'NPC 智能修复'),
            h('button', { className: 'dcnb-btn', disabled: busy, onClick: () => void refreshCatalog() }, '刷新目录'),
          ),
          h(
            'div',
            { className: 'dcnb-tags' },
            h(
              'button',
              { key: 'all', className: 'dcnb-chip', 'data-active': tag === 'all', onClick: () => { setTag('all'); setPage(1) } },
              '全部',
            ),
            /**
             * 「Agent」「CNB」是 Host 置顶的合成分类（Agent 跨标签聚合智能体模板，
             * CNB 是探索页源码仓库）；其余标签按模板数排序。
             * 原来把分类条硬截到前 28 个，置顶之外靠后的「AI 助手 / AI-Agent」会被截掉，
             * 所以这里给置顶分类留位置：先取置顶的两项，再补其余，总数仍控制在 28 以内。
             */
            (() => {
              const pinnedNames = ['Agent', 'CNB', 'CNB 模型', '需外部服务']
              const pinned = pinnedNames.map((name) => tags.find((entry) => entry.tag === name)).filter(Boolean)
              const rest = tags.filter((entry) => !pinnedNames.includes(entry.tag))
              return [...pinned, ...rest].slice(0, 28)
            })().map((entry) =>
              h(
                'button',
                {
                  key: entry.tag,
                  className: 'dcnb-chip',
                  'data-active': tag === entry.tag.toLowerCase(),
                  onClick: () => { setTag(entry.tag.toLowerCase()); setPage(1) },
                },
                `${entry.tag} ${entry.count}`,
              ),
            ),
          ),
          listState.status === 'error'
            ? h(Banner, null, listState.error)
            : rows.length === 0 && listState.status === 'ready'
              ? h('div', { className: 'dcnb-empty' }, '没有匹配的模板')
              : h(
                  'div',
                  { className: 'dcnb-market-grid' },
                  rows.map((row) =>
                    h(
                      'button',
                      {
                        key: row.code,
                        className: 'dcnb-tpl',
                        'data-active': selected?.code === row.code,
                        onClick: () => void select(row),
                      },
                      h(
                        'div',
                        { className: 'dcnb-tpl-head' },
                        /**
                         * 图标：URL 为空或加载失败时退回「首字母圆点」。
                         *
                         * 上游给的图标链接并不都可靠 —— 实测抽样 40 个有 2 个是
                         * 404/403（GitHub raw 上被删的文件、第三方站点的防盗链）。
                         * 直接渲染 `<img>` 会留下一个破图方块，比没有图标更难看。
                         * 所以接一个 onError，失败就换成首字母。
                         */
                        row.icon === '' || failedIcons.has(row.code)
                          ? h('span', { className: 'dcnb-tpl-dot' }, row.name.slice(0, 1).toUpperCase())
                          : h('img', {
                              className: 'dcnb-tpl-icon',
                              src: row.icon,
                              alt: '',
                              loading: 'lazy',
                              referrerPolicy: 'no-referrer',
                              onError: () => setFailedIcons((prev) => new Set(prev).add(row.code)),
                            }),
                        h('span', { className: 'dcnb-tpl-name' }, row.name),
                      ),
                      h('div', { className: 'dcnb-tpl-desc' }, row.description || '（没有描述）'),
                      h(
                        'div',
                        { className: 'dcnb-tpl-foot' },
                        h('span', { className: 'dcnb-tag' }, row.dsh || row.cnbModels
                          ? [row.dsh ? 'DSH' : 'CNB', row.modelCount ? row.modelCount + ' 模型' : null].filter(Boolean).join(' · ')
                          : `${row.services} 个服务`),
                        row.externalService && h('span', { className: 'dcnb-tag', 'data-tone': 'warn', title: row.externalService }, '需外部服务'),
                        row.agent === true ? h('span', { className: 'dcnb-tag', 'data-tone': 'ok', title: '属于 Agent 分类：智能体 / AI 助手 / Agent 框架' }, 'Agent') : null,
                        row.networkRestriction
                          ? h('span', { className: 'dcnb-tag', 'data-tone': 'warn', title: row.networkRestriction }, '需要公网 UDP')
                          : row.ports.slice(0, 2).map((port) => h('span', { key: port.port, className: 'dcnb-tag' }, `:${port.port}`)),
                        /**
                         * 上游配置不完整：模板声明了应用，但镜像栏是数据库/基础运行时，
                         * 或干脆为空。容器能起，但起的不是那个软件 —— 用户点之前就该知道。
                         */
                        row.suspect
                          ? h('span', {
                              className: 'dcnb-tag',
                              'data-tone': 'warn',
                              title: '上游模板把数据库或基础运行时填进了应用镜像栏，部署后起的不是应用本身',
                            }, '⚠ 配置不完整')
                          : null,
                        h('span', { className: 'dcnb-spacer' }),
                        h('span', { className: 'dcnb-muted', style: { fontSize: 10.5 } }, `${row.deployments} 次部署`),
                      ),
                    ),
                  ),
                ),
          pages > 1
            ? h(
                'div',
                { className: 'dcnb-row', style: { marginTop: 10, justifyContent: 'center' } },
                h('button', { className: 'dcnb-btn', disabled: page <= 1, onClick: () => setPage((value) => Math.max(1, value - 1)) }, '上一页'),
                h('span', { className: 'dcnb-muted' }, `${page} / ${pages}`),
                h('button', { className: 'dcnb-btn', disabled: page >= pages, onClick: () => setPage((value) => value + 1) }, '下一页'),
              )
            : null,
        ),

        selected === null
          ? null
          : h(
              Card,
              {
                title: h(
                  'span',
                  { style: { fontSize: 16, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 8 } },
                  // 详情里也显示图标：列表点击进来后一眼确认是同一个项目。
                  detail !== null && detail.icon !== '' && !failedIcons.has(selected.code)
                    ? h('img', {
                        className: 'dcnb-tpl-icon',
                        src: detail.icon,
                        alt: '',
                        referrerPolicy: 'no-referrer',
                        onError: () => setFailedIcons((prev) => new Set(prev).add(selected.code)),
                      })
                    : null,
                  `部署「${selected.name}」`,
                ),
                /**
                 * 「模板来源」只在 Zeabur 条目上有意义。
                 *
                 * 目录现在混了 Zeabur / Runtipi / Dokploy / Coolify / Portainer 五个源，
                 * 原来无条件拼 `zeabur.com/zh-CN/templates/<code>` —— 点开对非 Zeabur
                 * 条目就是一个 404 页面。这里按 code 前缀判断来源，没有可靠外链就不渲染。
                 */
                extra: detail === null
                  ? null
                  : (() => {
                      const code = String(selected.code)
                      // 内置 DSH Agent 没有 Zeabur 上游模板页，不渲染无效外链。
                      if (detail.dsh === true) return null
                      if (/^(RT|DK|CO|LS|TN)-/.test(code)) return null
                      return h('a', { className: 'dcnb-link', href: `https://zeabur.com/zh-CN/templates/${selected.code}`, target: '_blank', rel: 'noreferrer' }, '模板来源 ↗')
                    })(),
              },
              detailError === null ? null : h(Banner, null, detailError),
              /**
               * 上游配置不完整的说明。
               *
               * 这是用户决定「要不要部署」的地方，必须说清楚会发生什么 ——
               * 只说「配置不完整」太含糊，他需要知道：容器会起来，但起的是数据库。
               * 同时给出路：要么自己改 .cnb.yml 里的镜像，要么换一个模板。
               */
              detail !== null && detail.suspect === true && !detail.verdict?.blocked
                ? h(Banner, { tone: 'warn' },
                    '这个模板的上游配置不完整：应用那一栏的镜像被填成了数据库或基础运行时，',
                    '部署后会起一个数据库容器（能看到 5432 这类端口），而不是这个应用本身。',
                    h('br'),
                    '仍然可以部署 —— 起来之后在仓库根的 .cnb.yml 里把镜像换成正确的再重启环境即可；',
                    '或者先看看同名的其他版本（例如不带「Template」后缀的那个）。')
                : null,
              detail === null
                ? h('div', { className: 'dcnb-muted' }, '读取模板详情…')
                : h(
                    React.Fragment,
                    null,
                    h('p', { className: 'dcnb-muted', style: { margin: '0 0 10px', lineHeight: 1.6 } }, detail.description),
                    dshDetail
                      ? h(
                          'div',
                          {
                            style: {
                              marginBottom: 12,
                              padding: 10,
                              borderRadius: 8,
                              border: '1px solid var(--dsw-alias-border-l1)',
                              lineHeight: 1.7,
                              fontSize: 12,
                            },
                          },
                          h('div', { style: { fontWeight: 600, marginBottom: 4 } }, '已预配置 DSH Agent（无需再填模型配置）'),
                          h('div', { className: 'dcnb-muted' }, '· CNB 网关 127.0.0.1:8794：模型请求在云环境内经 CNB AI 网关转发'),
                          h('div', { className: 'dcnb-muted' }, '· 令牌来自平台注入的 CNB_TOKEN，不落盘，也不写进仓库配置'),
                          h('div', { className: 'dcnb-muted' }, `· ${dshModels.length} 个模型各自带推理档位，图片输入开启`),
                          h('div', { className: 'dcnb-muted' }, `· 默认 ${dshMeta.defaultModel ?? 'deepseek-v4.1-flash'} / ${dshMeta.defaultEffort ?? 'max'}`),
                          h('div', { className: 'dcnb-muted' }, '· 部署完成后直接给出免 token 链接，点开即可使用'),
                        )
                      : null,
                    dshDetail
                      ? h(
                          'div',
                          { style: { marginBottom: 12 } },
                          h('div', { className: 'dcnb-muted', style: { fontSize: 12, marginBottom: 6 } }, `内置模型（${dshModels.length} 个）：id: 推理档位`),
                          h(
                            'div',
                            { className: 'dcnb-tags' },
                            dshModels.map((model) => {
                              const efforts = Array.isArray(model.efforts) ? model.efforts : []
                              const meta = [
                                model.name ?? model.id,
                                Number.isFinite(model.contextWindow) ? `上下文 ${model.contextWindow}` : null,
                                Number.isFinite(model.maxTokens) ? `输出 ${model.maxTokens}` : null,
                                model.vision === true ? '支持图片输入' : null,
                              ].filter(Boolean).join(' · ')
                              return h(
                                'span',
                                { key: model.id, className: 'dcnb-tag', title: meta },
                                `${model.id}: ${efforts.length > 0 ? efforts.join('/') : '默认'}`,
                                model.vision === true ? h('span', { style: { marginLeft: 5, opacity: 0.75 } }, '图片') : null,
                              )
                            }),
                          ),
                        )
                      : null,
                    detail.kind === 'template' && detail.verdict?.reason
                      ? h(Banner, { tone: detail.verdict.blocked ? 'error' : 'warn' }, detail.verdict.reason)
                      : null,
                    detail.imageCheck?.note
                      ? h(Banner, { tone: 'error' }, detail.imageCheck.note)
                      : detail.imageCheck?.unknown > 0
                        ? h(Banner, { tone: 'warn' }, `${detail.imageCheck.unknown} 个镜像暂时无法核实。继续部署可能消耗额度。`)
                        : null,
                    h(
                      'div',
                      { className: 'dcnb-list', style: { marginBottom: 12 } },
                      detail.services.map((service) =>
                        h(
                          'div',
                          { key: service.name, className: 'dcnb-item' },
                          h(
                            'div',
                            { className: 'dcnb-main' },
                            h(
                              'div',
                              { className: 'dcnb-title' },
                              service.name,
                              detail.plan?.primary === service.name ? h('span', { className: 'dcnb-tag', 'data-tone': 'ok' }, '对外') : null,
                              service.ports.map((port) => h('span', { key: `${port.p}/${port.t}`, className: 'dcnb-tag' }, `${port.p}/${port.t}`)),
                            ),
                            h('div', { className: 'dcnb-mono dcnb-muted' }, service.image),
                          ),
                        ),
                      ),
                    ),
                    h('div', { className: 'dcnb-grid', style: { marginBottom: 10 } },
                      /**
                       * 组织：下拉选择（与「一键接入模型」同一套三态）。
                       *
                       * 读到清单时给出 <select>（含「手动输入其他组织…」出口）；
                       * 读取中/读不到时退回输入框，不挡部署。
                       */
                      h('label', { className: 'dcnb-muted' }, orgs === null
                        ? '组织（读取中…）'
                        : '组织', h('br'),
                        orgs === null
                          ? h('select', { className: 'dcnb-select', disabled: true, style: { width: '100%' } },
                              h('option', null, '读取组织中…'))
                          : Array.isArray(orgs) && orgs.length > 0 && !orgManual
                            ? h('select', {
                                className: 'dcnb-select',
                                value: org,
                                onChange: (event) => {
                                  if (event.target.value === '__manual__') { setOrgManual(true); setOrg(''); return }
                                  setOrg(event.target.value)
                                },
                                style: { width: '100%' },
                              },
                                ...orgs.map((item) => h('option', { key: item.slug, value: item.slug },
                                  `${item.slug}${item.role === null || item.role === undefined ? '' : `（${item.role}）`}`)),
                                h('option', { value: '__manual__' }, '手动输入其他组织…'),
                              )
                            : h('input', {
                                className: 'dcnb-input',
                                value: org,
                                onChange: (event) => setOrg(event.target.value),
                                placeholder: 'your-org',
                                style: { width: '100%' },
                              }),
                        orgsError === null
                          ? null
                          : h('span', { className: 'dcnb-muted', style: { fontSize: 11, display: 'block', marginTop: 4 } },
                              `读取组织列表失败（${orgsError}），已退回手动填写。`,
                              h('span', { onClick: () => { setOrgs(null); setOrgsError(null); setOrgManual(false); void loadOrgs() }, style: { marginLeft: 6, cursor: 'pointer', textDecoration: 'underline' } }, '重试'),
                            )),
                      h('label', { className: 'dcnb-muted' }, '仓库名（留空＝按模板名自动）', h('br'),
                        h('input', { className: 'dcnb-input', value: repoName, onChange: (event) => setRepoName(event.target.value), placeholder: 'tpl-…', style: { width: '100%' } })),
                      h('label', { className: 'dcnb-muted' }, 'CPU 核数（内存＝2×）', h('br'),
                        h(ComboBox, {
                          value: String(cpus),
                          onChange: (next) => setCpus(next),
                          placeholder: '4 核 / 8G',
                          options: choices.map((choice) => ({
                            value: String(choice.cpus),
                            label: choice.label,
                            hint: choice.note ?? `内存 ${choice.memoryGb}G`,
                          })),
                        }),
                        h('span', { className: 'dcnb-muted', style: { fontSize: 11, display: 'block', marginTop: 4 } },
                          cpuValue(cpus) === 0.5 ? halfCoreHint : detail.kind === 'cnb-repo'
                            ? '克隆时会覆盖仓库 .cnb.yml 中已有的核数设置。'
                            : 'CNB amd64 标准档为 1–64 整数核，内存按每核 2 GB 估算。')),
                      h('label', { className: 'dcnb-muted' }, '环境保活', h('br'),
                        h('input', { className: 'dcnb-input', value: keepalive, onChange: (event) => setKeepalive(event.target.value), placeholder: '18h', style: { width: '100%' } })),
                    ),
                    detail.externalService && h('div', { className: 'dcnb-muted', style: { marginBottom: 10 } },
                      '外部服务：' + detail.externalService + '。部署前请确认已具备相应授权。'),
                    detail.gateway && h('div', { className: 'dcnb-muted', style: { marginBottom: 10 } },
                      `CNB 本地网关 · 默认 ${detail.gateway.model}，可用模型：${detail.gateway.models.join('、')}。自动注入 OpenAI 兼容配置，使用组织 AI 额度。部分应用需在站内选择模型。仅支持聊天，不提供嵌入或语音接口。`),
                    (detail.variables ?? []).length === 0
                      ? null
                      : h(
                          'div',
                          { style: { marginBottom: 10 } },
                          h('div', { className: 'dcnb-muted', style: { marginBottom: 6 } },
                            '模板变量（密码类请你自己填；留空＝不注入这个变量，你到站点上设置；域名类留空＝自动用预览域名）'),
                          h(
                            'div',
                            { className: 'dcnb-grid' },
                            detail.variables.map((variable) => {
                              /**
                               * 密码类用 password 输入框：一是不该在屏幕上明晃晃
                               * 展示，二是浏览器会提示生成强密码 —— 那是用户自己的
                               * 密码管理器在起作用，比插件替他编一个合适得多。
                               */
                              const isSecret = /PASSWORD|PASS|SECRET|TOKEN|_KEY$|API_KEY/i.test(variable.k)
                              /**
                               * 账号类单独标出来。
                               *
                               * 实测 MoonTVPlus：面板原来对 `USERNAME` 不给任何提示，
                               * 用户只看到「站长密码」一个带「由你填」标签的框，很自然
                               * 以为账号是自动的 —— 而它不填就不创建管理员。
                               * 账号和密码是一对，必须一起提示。
                               */
                              /**
                               * 账号 vs 显示名：**两者维度不同，不能一律说「必填」。**
                               *
                               * 实测 MoonTVPlus：它的 `USERNAME` 只是写进 token 的显示名，
                               * 登录页只有一个「输入访问密码」框，输密码即进 —— 标成
                               * 「必填账号」会让用户以为要填登录名，找不到框反而更困惑。
                               *
                               * 而 Grafana 的 `GF_SECURITY_ADMIN_USER` 是真登录账号（和密码一起
                               * 提交给 /login），Nextcloud 的 `NEXTCLOUD_ADMIN_USER` 同理。
                               *
                               * 判据：只有「带 ADMIN_ / LOGIN / _USER 这种明确指向登录身份」的才算
                               * 真账号；裸 `USERNAME` 归为显示名 —— 它太常被当成昵称用。
                               */
                              const isLoginAccount = /ADMIN_USER|_USER$|^USER$|_LOGIN$|LOGIN_USER/i.test(variable.k)
                              const isDisplayName = !isLoginAccount && /^USERNAME$|^NAME$|^DISPLAY_NAME$/i.test(variable.k)
                              return h(
                                'label',
                                { key: variable.k, className: 'dcnb-muted' },
                                `${variable.q ?? variable.k}（${variable.k}）`,
                                isSecret ? h('span', { className: 'dcnb-tag', 'data-tone': 'warn' }, '由你填')
                                  : isLoginAccount ? h('span', { className: 'dcnb-tag', 'data-tone': 'warn' }, '登录账号 · 必填')
                                    : isDisplayName ? h('span', { className: 'dcnb-tag' }, '显示名 · 非登录账号')
                                      : null,
                                h('br'),
                                h('input', {
                                  className: 'dcnb-input',
                                  type: isSecret ? 'password' : 'text',
                                  autoComplete: isSecret ? 'new-password' : 'off',
                                  value: envInputs[variable.k] ?? '',
                                  placeholder: variable.y === 'DOMAIN'
                                    ? '留空＝自动使用端口预览域名'
                                    : isSecret
                                      ? '自己设一个密码；留空就在站点上首次启动时设'
                                      : isLoginAccount
                                        ? '登录后台用的账号，必填（例如 admin）'
                                        : isDisplayName
                                          ? '后台显示的昵称；登录只用密码，不需要它'
                                          : '可留空',
                                  onChange: (event) => setEnvInputs((previous) => ({ ...previous, [variable.k]: event.target.value })),
                                  style: { width: '100%' },
                                }),
                              )
                            }),
                          ),
                        ),
                    /**
                     * 按钮组：镜像条目与 CNB 源码仓库是两条完全不同的路。
                     *
                     * · 镜像条目：建仓库 → 写 .cnb.yml → docker run，一键完成；
                     * · CNB 源码仓库：它是**别人的仓库**，正确用法是 fork 到自己
                     *   组织再开 WebIDE。所以这里给「去 CNB 看 / Fork」而不是「部署」——
                     *   点部署只会得到「没有可用镜像」，那是最糟的体验。
                     */
                    h(
                      'div',
                      { className: 'dcnb-row', style: { marginTop: 4 } },
                      /**
                       * CNB 源码仓库与镜像模板共用同一个「部署」按钮。
                       *
                       * 用户要的是「一键」，不该因为来源不同而多学一套操作。
                       * 底层确实不同（镜像走 docker run，CNB 仓库走 git 克隆），
                       * 但那是我该处理的事 —— 对他而言就是点一下、等几秒、拿到仓库。
                       */
                      /**
                       * GPU 类不能一键启动。
                       *
                       * 这些仓库的 .cnb.yml 指定了 `cnb:arch:amd64:gpu`，没有 GPU
                       * 额度时环境根本起不来；就算有，GPU 核时也比普通核时贵得多。
                       * 所以按钮改成明确的提示，而不是让人点了等一个失败。
                       *
                       * 克隆本身仍然允许 —— 仓库拿到手是有价值的（能读代码、能改配置），
                       * 只是不自动启动。
                       */
                      h(
                        'button',
                        {
                          className: 'dcnb-btn',
                          'data-tone': 'primary',
                          disabled: busy || (detail.kind === 'template' && detail.deployable !== true),
                          onClick: () => void deploy(),
                        },
                        busy
                          ? '部署中…'
                          : detail.runMode === 'gpu'
                            ? '仅克隆（需 GPU，不启动）'
                            : detail.kind === 'template' && !detail.deployable
                              ? '暂不可部署'
                              : detail.dsh === true
                                ? '一键部署 DSH'
                                : detail.plan?.serviceOnly ? '仅部署服务' : '一键部署',
                      ),
                      detail.kind === 'template'
                        ? h('button', { className: 'dcnb-btn', disabled: busy, onClick: () => void showPlan() }, '预览 .cnb.yml')
                        : null,
                      h('span', { className: 'dcnb-spacer' }),
                      h(
                        'span',
                        { className: 'dcnb-muted', style: { fontSize: 11 } },
                        detail.kind === 'cnb-repo'
                          ? '克隆到你自己的组织，几秒到几十秒，不占开发核时'
                          : detail.dsh === true
                            ? '建仓库 → 写配置 → 起云环境 → 安装 DSH → 采集免 token 链接，约 2–5 分钟'
                            : !detail.deployable ? '可预览配置，未使用构建或开发额度'
                              : detail.plan?.serviceOnly ? '建仓库 → 写配置 → 起云环境 → 检查容器'
                                : '建仓库 → 写配置 → 起云环境 → 采集预览地址，约 1–4 分钟',
                      ),
                    ),
                    previewOpen && preview !== null
                      ? h(
                          'div',
                          { style: { marginTop: 10 } },
                          h('div', { className: 'dcnb-muted', style: { marginBottom: 6 } }, `将写入仓库的 .cnb.yml（主服务 ${preview.plan?.primary}，端口 ${preview.plan?.previewPorts.join(', ') || '无网页入口'}）`),
                          h('pre', { className: 'dcnb-code' }, preview.yml),
                        )
                      : null,
                    result === null
                      ? null
                      : h(
                          'div',
                          { style: { marginTop: 12 } },
                          h(Steps, { steps: result.steps ?? [] }),
                          h(RepairSummary, { harvest: result.harvest }),
                          !result.ready && result.repo ? h('button', { className: 'dcnb-btn', onClick: () => openRepair(result.repo) }, '反馈给 NPC 修复') : null,
                          /**
                           * 登录信息：**只回显用户自己填过的**。
                           *
                           * 插件不生成密码，所以这里通常是空的。那种情况下显示
                           * `needsUserPassword` 那一栏 —— 明确告诉用户「这些密码
                           * 请在站点上自己设」，而不是让他对着登录页猜。
                           */
                          (result.credentials ?? []).length > 0
                            ? h(
                                'div',
                                { style: { marginTop: 10, padding: 10, borderRadius: 8, border: '1px solid var(--dsw-alias-border-l1)' } },
                                h('div', { className: 'dcnb-muted', style: { marginBottom: 6, fontWeight: 600 } }, '你填写的登录信息'),
                                h(
                                  'div',
                                  { className: 'dcnb-kv' },
                                  result.credentials.map((row) =>
                                    h(React.Fragment, { key: row.key },
                                      h('dt', null, row.label),
                                      h('dd', { className: 'dcnb-mono', style: { display: 'flex', alignItems: 'center', gap: 8 } },
                                        h('span', null, row.value),
                                        h(CopyButton, { text: row.value }),
                                      ),
                                    ),
                                  ),
                                ),
                              )
                            : null,
                          (result.needsUserPassword ?? []).length === 0
                            ? null
                            : h(
                                'div',
                                { style: { marginTop: 10, padding: 10, borderRadius: 8, border: '1px solid var(--dsw-alias-border-l1)' } },
                                h('div', { className: 'dcnb-muted', style: { marginBottom: 6, fontWeight: 600 } }, '还需要你填写账号 / 密码 / 密钥'),
                                h('div', { className: 'dcnb-muted', style: { lineHeight: 1.7 } },
                                  '这些变量留空了，插件没有替你生成：',
                                  h('br'),
                                  h('span', { className: 'dcnb-mono' }, result.needsUserPassword.join(', ')),
                                  h('br'),
                                  '带 USERNAME / ADMIN_USER 这类账号变量时，账号和密码要一起填 —— 只填密码不会创建管理员。或者打开站点按它自己的首启动流程创建。'),
                              ),
                          /*
                           * 安装向导型应用：它不读环境变量，要在网页上填数据库。
                           *
                           * 实测 Sub2API：向导默认 host=localhost，报
                           * `dial tcp [::1]:5432: connect: connection refused`。
                           * 用户不知道数据库容器的名字，也就无从填对。
                           * 这里把该填的每个值列出来，照着抄即可。
                           */
                          result.plan?.wizard != null
                            ? h(
                                'div',
                                { style: { marginTop: 10, padding: 10, borderRadius: 8, border: '1px solid var(--dsw-alias-border-l1)' } },
                                h('div', { className: 'dcnb-muted', style: { marginBottom: 6, fontWeight: 600 } }, '安装向导：请填这些值'),
                                h('div', { className: 'dcnb-muted', style: { lineHeight: 1.7, marginBottom: 8 } }, result.plan.wizard.note),
                                h('div', { className: 'dcnb-kv' },
                                  Object.entries(result.plan.wizard.database ?? {}).map(([key, value]) =>
                                    h(React.Fragment, { key: `db-${key}` },
                                      h('dt', null, `数据库 ${key}`),
                                      h('dd', { className: 'dcnb-mono' }, String(value)),
                                    ),
                                  ),
                                  Object.entries(result.plan.wizard.redis ?? {}).map(([key, value]) =>
                                    h(React.Fragment, { key: `redis-${key}` },
                                      h('dt', null, `Redis ${key}`),
                                      h('dd', { className: 'dcnb-mono' }, String(value)),
                                    ),
                                  ),
                                ),
                              )
                            : null,
                          /*
                           * 插件已经替你装好了：直接给账号和密码。
                           *
                           * 适用于「安装向导型」应用（当前是 Sub2API）：它启动后要求你在网页上
                           * 手填数据库 host/port/user/password 才能用。那些值插件全都知道，
                           * 所以 stage 里直接调它的 /setup/install 跑完安装，
                           * 这里只把结果（账号 + 密码）摆出来，复制就能登录。
                           */
                          result.installed != null
                            ? h(
                                'div',
                                { style: { marginTop: 10, padding: 10, borderRadius: 8, border: '1px solid var(--dsw-alias-border-l1)' } },
                                h('div', { className: 'dcnb-muted', style: { marginBottom: 6, fontWeight: 600 } }, '已自动完成安装，用下面的账号登录'),
                                h('div', { className: 'dcnb-kv' },
                                  h('dt', null, '账号'),
                                  h('dd', { className: 'dcnb-mono', style: { display: 'flex', alignItems: 'center', gap: 8 } },
                                    h('span', null, result.installed.account),
                                    h(CopyButton, { text: result.installed.account }),
                                  ),
                                  h('dt', null, '密码'),
                                  h('dd', { className: 'dcnb-mono', style: { display: 'flex', alignItems: 'center', gap: 8 } },
                                    h('span', null, result.installed.password ?? '(安装时未设置)'),
                                    result.installed.password == null
                                      ? null
                                      : h(CopyButton, { text: result.installed.password }),
                                  ),
                                ),
                              )
                            : null,
                          result.setup === 'needs-manual'
                            ? h(
                                'div',
                                { style: { marginTop: 10, padding: 10, borderRadius: 8, border: '1px solid var(--dsw-alias-border-l1)' } },
                                h('div', { className: 'dcnb-muted', style: { fontWeight: 600, marginBottom: 6 } }, '自动安装没成功，需要你手动完成'),
                                h('div', { className: 'dcnb-muted', style: { lineHeight: 1.7 } }, '打开站点会进安装向导。数据库 Host 一定要填容器名（例如 PostgreSQL），不要填 localhost。'),
                              )
                            : null,
                          result.dsh != null && typeof result.dsh === 'object'
                            ? (result.dsh.url
                                ? h(
                                    'div',
                                    {
                                      style: {
                                        marginTop: 10,
                                        padding: 10,
                                        borderRadius: 8,
                                        border: '1px solid var(--dsw-alias-state-success-primary)',
                                      },
                                    },
                                    h('div', { style: { fontWeight: 600, marginBottom: 6 } }, 'DSH Web 已就绪（免 token 直接打开）'),
                                    h(
                                      'div',
                                      { className: 'dcnb-row' },
                                      h('a', { className: 'dcnb-btn', 'data-tone': 'primary', href: result.dsh.url, target: '_blank', rel: 'noreferrer' }, '打开 DSH Web'),
                                      h(CopyButton, { text: result.dsh.url }),
                                    ),
                                    h(
                                      'div',
                                      { className: 'dcnb-muted', style: { marginTop: 6, fontSize: 11.5 } },
                                      `已预配置 ${result.dsh.models?.length ?? dshModels.length} 个模型 · 默认 ${result.dsh.defaultModel ?? 'deepseek-v4.1-flash'} / ${result.dsh.defaultEffort ?? 'max'}`,
                                    ),
                                    result.dsh.baseUrl
                                      ? h('div', { className: 'dcnb-muted dcnb-mono', style: { marginTop: 4, fontSize: 10.5 } }, `入口 ${result.dsh.baseUrl}`)
                                      : null,
                                  )
                                : h(Banner, { tone: 'warn' },
                                    'DSH Agent 已部署，但暂时还没采集到免 token 登录链接：请稍后点「刷新地址」，或查看构建日志确认 DSH 安装是否完成。'))
                            : null,
                          result.ready || result.buildLogUrl ? h(
                                'div',
                                { style: { marginTop: 10 } },
                                result.dsh?.url || !result.ready || (result.urls ?? []).length === 0
                                  ? null
                                  : h(
                                      'div',
                                      { className: 'dcnb-list' },
                                      result.urls.map((url) =>
                                        h(
                                          'div',
                                          { key: url, className: 'dcnb-row', style: { justifyContent: 'space-between' } },
                                          h('a', { className: 'dcnb-link dcnb-mono', href: url, target: '_blank', rel: 'noreferrer' }, url),
                                          h(CopyButton, { text: url }),
                                        ),
                                      ),
                                    ),
                                h('div', { className: 'dcnb-row', style: { marginTop: 8 } },
                                  h('a', { className: 'dcnb-btn', href: result.webide ?? result.repoUrl, target: '_blank', rel: 'noreferrer' }, '打开 WebIDE'),
                                  h('a', { className: 'dcnb-btn', href: result.repoUrl, target: '_blank', rel: 'noreferrer' }, '仓库'),
                                  h('a', { className: 'dcnb-btn', href: result.buildLogUrl, target: '_blank', rel: 'noreferrer' }, '构建日志'),
                                ),
                              )
                            : null,
                        ),
                  ),
            ),

        h(
          Card,
          {
            title: '部署记录',
            extra: h('button', { className: 'dcnb-btn', onClick: () => void loadBook() }, '刷新'),
          },
          book === null
            ? h('div', { className: 'dcnb-muted' }, '读取部署记录…')
            : (book.items ?? []).length === 0
              ? h('div', { className: 'dcnb-empty' }, '还没有从模板市场部署过东西')
              : h(
                  'div',
                  { className: 'dcnb-list' },
                  book.items.map((row) => {
                    const dshUrl = typeof row.dsh === 'object' && row.dsh !== null && typeof row.dsh.url === 'string' && row.dsh.url !== ''
                      ? row.dsh.url
                      : null
                    // 部署记录里 row.urls 含带 token 的 DSH 链接；已用「打开 DSH Web」单独展示时不再重复。
                    const otherUrls = (row.urls ?? []).filter((url) => url !== dshUrl)
                    return h(
                      'div',
                      { key: row.repo, className: 'dcnb-item' },
                      h(
                        'div',
                        { className: 'dcnb-main' },
                        h(
                          'div',
                          { className: 'dcnb-title' },
                          row.template,
                          row.dsh === true || (row.dsh !== null && typeof row.dsh === 'object')
                            ? h('span', { className: 'dcnb-tag', 'data-tone': 'ok' }, 'DSH')
                            : null,
                          h('span', { className: 'dcnb-tag' }, row.repo),
                          row.environment === null
                            ? h('span', { className: 'dcnb-tag', 'data-tone': 'warn' }, '环境未运行')
                            : h('span', { className: 'dcnb-tag', 'data-tone': 'ok' }, row.environment.status),
                        ),
                        dshUrl
                          ? h(
                              'div',
                              { className: 'dcnb-row', style: { marginTop: 6 } },
                              h('a', { className: 'dcnb-btn', 'data-tone': 'primary', href: dshUrl, target: '_blank', rel: 'noreferrer' }, '打开 DSH Web'),
                              h(CopyButton, { text: dshUrl }),
                            )
                          : null,
                        otherUrls.length > 0
                          ? h(
                              'div',
                              { className: 'dcnb-list', style: { marginTop: 6 } },
                              otherUrls.map((url) => h('a', { key: url, className: 'dcnb-link dcnb-mono', href: url, target: '_blank', rel: 'noreferrer' }, url)),
                            )
                          : dshUrl
                            ? null
                            : h('div', { className: 'dcnb-muted', style: { fontSize: 11.5 } }, row.previewReason ?? (row.plan?.serviceOnly ? '仅提供网络服务，无网页入口' : '还没有采集到预览地址')),
                        row.environment?.sn === row.sn && row.environment ? h(RepairSummary, { harvest: row.harvest }) : null,
                        h('div', { className: 'dcnb-muted', style: { fontSize: 11, marginTop: 4 } }, `记录于 ${new Date(row.at).toLocaleString()}`),
                      ),
                      h(
                        'div',
                        { className: 'dcnb-row' },
                        row.canRepair ? h('button', { className: 'dcnb-btn', onClick: () => openRepair(row.repo) }, row.repair ? '查看 NPC 修复' : '反馈给 NPC 修复') : null,
                        h('button', { className: 'dcnb-btn', disabled: refreshing === row.repo, onClick: () => void refreshOne(row) }, refreshing === row.repo ? '采集中…' : row.plan?.serviceOnly ? '查看状态' : '刷新地址'),
                        h('a', { className: 'dcnb-btn', href: `${status.plugin?.webOrigin ?? 'https://cnb.cool'}/${row.repo}`, target: '_blank', rel: 'noreferrer' }, '仓库'),
                      ),
                    )
                  }),
                ),
          book?.file === undefined || book?.file === null
            ? null
            : h('div', { className: 'dcnb-muted', style: { fontSize: 10.5, marginTop: 8 } }, `记录文件：${book.file}`),
        ),
      )
    }

    /** 一键复制：面板里到处要用，复制失败（非安全上下文）时也不报错，只是没反应。 */
    function CopyButton({ text }) {
      const [done, setDone] = useState(false)
      return h(
        'button',
        {
          className: 'dcnb-btn',
          onClick: () => {
            const write = navigator.clipboard?.writeText(text)
            if (write === undefined) return
            write.then(() => {
              setDone(true)
              window.setTimeout(() => setDone(false), 1600)
            }).catch(() => {})
          },
        },
        done ? '已复制' : '复制',
      )
    }

    /** 部署步骤：与「模型接入」同一个呈现方式，成功/失败一眼可见。 */
    function Steps({ steps }) {
      if (steps.length === 0) return null
      return h(
        'div',
        { className: 'dcnb-steps' },
        steps.map((step) =>
          h(
            'div',
            { key: `${step.id}-${step.at}`, className: 'dcnb-step', 'data-state': step.state },
            h('span', { className: 'dcnb-step-dot' }),
            h('span', { className: 'dcnb-step-name' }, step.id),
            h('span', { className: 'dcnb-muted dcnb-step-detail' }, typeof step.detail === 'string' ? step.detail : JSON.stringify(step.detail).slice(0, 160)),
          ),
        ),
      )
    }

    function AssistantSettings({ data, busy, submit, close, vpnOnly = false }) {
      const { space, defaults, models, org } = data
      const [settings, setSettings] = useState(() => {
        const { cpus, hours, keepAlive, model, octop = false, vpn = false, vpnCountry = '' } = space ?? defaults
        return { cpus: cpuValue(cpus) ?? defaults.cpus, hours, keepAlive, model, octop, vpn, vpnCountry }
      })
      const update = (key, value) => setSettings(current => ({ ...current, [key]: value }))
      const proxyChanged = settings.vpn !== !!space?.vpn || (settings.vpn && settings.vpnCountry !== (space?.vpnCountry || ''))
      const changed = space?.configured && (proxyChanged || Number(settings.cpus) !== cpuValue(space.cpus) || Number(settings.hours) !== space.hours || settings.octop !== Boolean(space.octop))
      return h('form', {
        className: 'dcnb-assist-center',
        onSubmit: event => {
          event.preventDefault()
          void submit({ ...settings, cpus: Number(settings.cpus), hours: Number(settings.hours) })
        },
      },
        h('h2', null, vpnOnly ? 'OpenRung 代理' : space?.configured ? '工作区设置' : '给助理一个固定的工作区'),
        h('div', { className: 'dcnb-muted', style: { lineHeight: 1.7 } },
          space?.created ? space.repo : '将在所选组织创建私有仓库和专用工作区。默认开启 Octop，首次拉取镜像需要几分钟。'),
        h('label', { className: 'dcnb-row' },
          h('input', { type: 'checkbox', role: 'switch', checked: settings.vpn, disabled: busy, onChange: e => update('vpn', e.target.checked) }),
          '启用 OpenRung 代理'),
        settings.vpn ? h(React.Fragment, null,
          h('div', { className: 'dcnb-row' }, '中继地区', h(VpnCountryPicker, { disabled: busy,
            value: settings.vpnCountry, onChange: code => update('vpnCountry', code) })),
          h('div', { className: 'dcnb-muted' }, '工作区和 Octop 分别通过社区中继联网。请优先使用 HTTPS。中继不可用时，工作区可能无法完成启动。')) : null,
        vpnOnly ? h('div', { className: 'dcnb-muted' }, '仅修改当前助理仓库的 .cnb.yml。本机、独立 NPC 构建和本地模型网关连接不受影响。')
          : h(React.Fragment, null,
            h('div', { className: 'dcnb-assist-fields' },
              h('label', null, '处理器与内存',
                h('select', { className: 'dcnb-select', value: settings.cpus, onChange: e => update('cpus', e.target.value) },
                  h('option', { value: 0.5 }, '0.5 核 · 1 GB（需节点支持）'),
                  Array.from({ length: 64 }, (_, i) => h('option', { key: i, value: i + 1 }, `${i + 1} 核 · ${(i + 1) * 2} GB`))),
                Number(settings.cpus) === 0.5 ? h('span', { className: 'dcnb-muted' }, halfCoreHint) : null),
              h('label', null, '保活时长',
                h('select', { className: 'dcnb-select', value: settings.hours, onChange: e => update('hours', e.target.value) },
                  Array.from({ length: 18 }, (_, i) => h('option', { key: i, value: i + 1 }, (i + 1) + ' 小时')))),
              h('label', null, 'WorkBuddyCode 模型',
                h('select', { className: 'dcnb-select', value: settings.model, onChange: e => update('model', e.target.value) },
                  models.map(item => h('option', { key: item.id, value: item.id }, item.label)))),
            ),
            h('label', { className: 'dcnb-row' },
              h('input', { type: 'checkbox', checked: settings.keepAlive, onChange: e => update('keepAlive', e.target.checked) }),
              '自动保活，到期后重新启动'),
            h('label', { className: 'dcnb-row' },
              h('input', { type: 'checkbox', checked: settings.octop, onChange: e => update('octop', e.target.checked) }),
              '在云环境运行 Octop，支持本地网关和 NPC'),
            settings.octop ? h('div', { className: 'dcnb-muted', style: { lineHeight: 1.7 } },
              '聊天时可切换本地网关与 NPC。NPC 会收到对话上下文，回答和调用工具可能分别触发构建。DSH 需保持在线。重建前请备份 Octop 数据。') : null,
          ),
        h('div', { className: 'dcnb-muted', style: { fontSize: 12, lineHeight: 1.75 } },
          'DSH 在线且当前账号已登录时，每 5 分钟巡检一次。运行环境、构建和调用模型会消耗所选组织的额度。切换组织后，已启动的工作区会继续运行。'),
        changed ? h(Banner, { tone: 'warn' }, '云环境配置在下一次启动时生效。需要立即生效时，请先保存，再选择重启该环境。') : null,
        h('div', { className: 'dcnb-row' },
          h('button', { className: 'dcnb-assist-start', type: 'submit', disabled: busy || !org || (vpnOnly && !proxyChanged) },
            busy ? '处理中…' : !org ? '请先选择组织' : !space?.created ? '创建并启动' : space.status === 'running' ? '保存设置' : '保存并启动'),
          space?.configured ? h('button', { type: 'button', className: 'dcnb-btn', onClick: close }, '返回对话') : null),
      )
    }

    const dotStates = { queued: '排队中', running: '运行中', succeeded: '已完成', failed: '失败', canceled: '已取消' }
    function DotIcon({ name }) {
      const paths = {
        check: 'M5 12l4 4L19 6',
        grid: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
        panel: 'M8 6a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0 M8 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0 M13 6h8M13 17h8',
        new: 'M13 5H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-7M17 4l3 3M10 14l.6-3.6L18 3a2 2 0 0 1 3 3l-7.4 7.4z',
        back: 'M15 5l-7 7 7 7', send: 'M12 20V4M5 11l7-7 7 7', plus: 'M12 4v16M4 12h16',
        close: 'M6 6l12 12M18 6 6 18', more: 'M4 12h.2M12 12h.2M20 12h.2',
        turn: 'M3 6v4a4 4 0 0 0 4 4h13m-5-5 5 5-5 5',
        file: 'M5 3h9l5 5v13H5zM14 3v6h5M9 13h6M9 17h4',
        folder: 'M3 5h7l2 2h9v13H3zM3 10h18',
        download: 'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4',
        upload: 'M12 16V3m-5 5 5-5 5 5M4 16v4h16v-4',
        person: 'M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21a8 7 0 0 1 16 0',
        brain: 'M12 5C10 1 5 3 5 7 1 8 2 14 4 15c-2 5 6 8 8 4 2 4 10 1 8-4 3-2 3-7-1-8 0-4-5-6-7-2zM12 5v14M5 7l3 3M19 7l-3 3M4 15h3m13 0h-3',
        box: 'M12 2 3 7v10l9 5 9-5V7zM3 7l9 5 9-5M12 12v10',
        clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 6v6l4 2',
        history: 'M3 12a9 9 0 1 1 2.6 6.4M3 6v6h6M12 7v5l3 2',
        chat: 'M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-6 4V6a2 2 0 0 1 2-2zM7 9h10M7 13h7',
        team: 'M13 8a3 3 0 1 1-6 0 3 3 0 0 1 6 0M3 20a7 6 0 0 1 14 0M17 5a3 3 0 0 1 0 6M18 14q4 1 4 6',
        settings: 'M3 7h4m5 0h9M3 17h9m5 0h4M12 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0M17 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0',
        link: 'M10 14l4-4M9 8l3-3a5 5 0 0 1 7 7l-3 3M15 16l-3 3a5 5 0 0 1-7-7l3-3',
        forward: 'M9 5l7 7-7 7', refresh: 'M20 11a8 8 0 1 0-2 7M20 5v6h-6',
        shrink: 'M4 9h5V4m6 0v5h5M4 15h5v5m6 0v-5h5',
        enlarge: 'M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5',
        browser: 'M5 3h14a3 3 0 0 1 3 3v12a3 3 0 0 1-3 3H5a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3zM2 9h20M6 6h.1M9 6h.1',
        screen: 'M3 4h18v13H3zM8 21h8M12 17v4',
        run: 'M6 3v18l15-9z', key: 'M11 8a4 4 0 1 0 4 4h-4v-4M12 11l9-9m-5 5 3 3m-1-5 3 3',
        chart: 'M4 20V9m8 11V4m8 16v-7',
      }
      return h('svg', { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: name === 'more' ? 3 : 1.65, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
        h('path', { d: paths[name] }))
    }
    function dotButton(name, title, onClick, props = {}) {
      return h('button', { type: 'button', className: 'dcnb-dot-icon', 'aria-label': title, title, onClick, ...props }, h(DotIcon, { name }))
    }
    function dotLine(icon, label, hint, action, disabled = false) {
      return h('button', { key: label, className: 'dcnb-dot-line', type: 'button', onClick: action, disabled },
        h(DotIcon, { name: icon }), h('span', null, label), hint ? h('small', null, hint) : null)
    }
    function dotSection(title) {
      return h('div', { className: 'dcnb-dot-section' }, title)
    }
    function useAssistantName(owner, org) {
      const baseKey = 'assistantName:' + owner + ':'
      const key = owner && baseKey + (org || '')
      const [entry, setEntry] = useState(null)
      const read = useRef(0)
      useEffect(() => {
        if (!key) return
        const version = ++read.current
        callApi('ui.state.get', {}).then(result => {
          if (version !== read.current || result.owner !== owner) return
          const value = result.state?.[key] ?? result.state?.[baseKey]
          setEntry({ key, name: typeof value === 'string' ? value.trim() : '' })
        }).catch(() => {})
        return () => { read.current++ }
      }, [key, owner, baseKey])
      const name = (entry?.key === key && entry?.name) || 'don'
      async function save(next) {
        const version = ++read.current
        const result = await callApi('ui.state.set', { key, state: { value: next } })
        if (result.owner !== owner) throw new Error('账号已切换，请重新打开助理')
        if (!result.written || result.state?.[key] !== next) throw new Error('名字未保存，请重试')
        if (version === read.current) setEntry({ key, name: next })
      }
      return { name, save, key }
    }

    function AssistantName({ name, save }) {
      const [draft, setDraft] = useState(null)
      const [saving, setSaving] = useState(false)
      const [error, setError] = useState('')
      if (draft === null) return h('button', {
        type: 'button', className: 'dcnb-name-button', title: '修改助理名字', 'aria-label': '修改助理名字，当前为 ' + name,
        onClick: () => { setError(''); setDraft(name) },
      }, h('span', null, name))
      const next = draft.trim()
      const valid = !!next && !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(next)
      const cancel = () => { if (!saving) setDraft(null) }
      const submit = async event => {
        event.preventDefault()
        if (saving || !valid) return
        if (next === name) { cancel(); return }
        setSaving(true)
        setError('')
        try {
          await save(next)
          setDraft(null)
        } catch (e) { setError(e.message) }
        finally { setSaving(false) }
      }
      return h('form', { className: 'dcnb-name-edit', onSubmit: submit, onKeyDown: e => {
        if (e.key === 'Escape') {
          e.stopPropagation()
          if (!e.nativeEvent.isComposing) cancel()
        }
      } },
        h('div', null,
          h('input', { className: 'dcnb-input', 'aria-label': '助理名字', placeholder: '输入助理名字',
            autoFocus: true, autoComplete: 'off', maxLength: 24, value: draft, disabled: saving,
            onFocus: e => e.target.select(), onChange: e => { setDraft(e.target.value); setError('') } }),
          dotButton('close', '取消改名', cancel, { disabled: saving }),
          h('button', { type: 'submit', className: 'dcnb-dot-icon dcnb-name-save', disabled: saving || !valid,
            title: '保存名字', 'aria-label': '保存名字' }, h(DotIcon, { name: 'check' }))),
        error ? h('small', { role: 'alert' }, error) : null)
    }

    function DonAvatar() {
      return h('span', { className: 'dcnb-dot-avatar', 'aria-hidden': true }, h('i'))
    }
    function dotTime(at) {
      return at ? new Date(at).toLocaleString('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) : ''
    }
    function dotTick(state) {
      return h('span', { className: 'dcnb-dot-tick', 'data-state': state, 'aria-label': dotStates[state] },
        state === 'succeeded' ? '✓' : state === 'failed' ? '!' : state === 'canceled' ? '×' : '…')
    }
    function dotSource(turn) {
      return (turn.channel === 'cloud' ? '本地网关' : 'NPC') + ' · ' + turn.model
    }
    function dotSummary(turn) {
      return turn.error || turn.reply || turn.stage || dotStates[turn.status]
    }
    function AssistantMemory({ space, excerpt, busy, active, save, reload, back }) {
      const [base, setBase] = useState({ text: space.memory || '', revision: space.memoryRevision || '' })
      const [draft, setDraft] = useState(() => [base.text, excerpt].filter(Boolean).join('\n\n'))
      const [status, setStatus] = useState('')
      const changed = draft.trim() !== base.text
      const over = draft.length > 1600
      const locked = busy || active || !space.memoryReady
      const apply = (result, label) => {
        if (!result?.space?.memoryReady) { setStatus(''); return }
        const { memory, memoryRevision } = result.space
        setBase({ text: memory, revision: memoryRevision })
        setDraft(memory)
        setStatus(label)
      }
      const submit = async () => {
        if (locked || over || !changed) return
        if (!draft.trim() && !window.confirm('清空云端记忆？Git 历史中仍会保留旧版本。')) return
        setStatus('正在提交并核对仓库…')
        apply(await save({ text: draft, revision: base.revision, repo: space.repo, confirm: true }), '仓库已核对')
      }
      return h('div', { className: 'dcnb-dot-detail dcnb-memory' },
        h('div', { className: 'dcnb-ot-toolbar' }, h(DotIcon, { name: 'brain' }), h('strong', null, '云端长期记忆'),
          h('small', { role: 'status' }, status || (changed ? '尚未保存' : !space.memoryReady ? '未同步' :
            base.revision ? '已从仓库读取' : '尚未创建'))),
        h('p', { className: 'dcnb-memory-path' }, space.repo, ' · main', h('br'), h('code', null, 'DSH-MEMORY.md')),
        h('p', null, '环境重建后自动从仓库读取。所有对话共用，每轮都会提供给所选模型。保存会触发一次 CNB 构建，使用组织额度。'),
        h('p', null, '仓库成员可查看 Git 历史。请勿存入密码、密钥或隐私信息。'),
        space.memoryError ? h('p', { role: 'alert' }, space.memoryError) : null,
        space.memoryDraft ? h('button', { className: 'dcnb-btn', type: 'button', disabled: busy || draft.includes(space.memoryDraft),
          onClick: () => { setDraft([draft, space.memoryDraft].filter(Boolean).join('\n\n')); setStatus('') } }, '追加旧版本地记忆到草稿') : null,
        h('textarea', { 'aria-label': '长期记忆内容', value: draft, readOnly: busy,
          placeholder: '例如，默认用中文回答，先给结论，再列步骤。',
          onChange: e => { setDraft(e.target.value); setStatus('') },
          onKeyDown: e => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); void submit() }
          } }),
        over ? h('p', { role: 'alert' }, '请再精简 ' + (draft.length - 1600) + ' 个字符后保存。') : null,
        active ? h('p', null, '请等当前任务结束后再保存。') : null,
        h('div', { className: 'dcnb-ot-footer' },
          h('small', null, draft.length + ' / 1600'),
          h('button', { type: 'button', className: 'dcnb-btn', disabled: busy, onClick: async () => {
            if (changed && !window.confirm('重新读取将替换当前草稿，继续吗？')) return
            apply(await reload(), '已重新读取')
          } }, '重新读取'),
          h('button', { type: 'button', className: 'dcnb-assist-start', disabled: locked || over || !changed,
            onClick: submit }, draft.trim() ? '保存到仓库' : '清空云端记忆')))
    }

    function exportConversation(thread) {
      const text = thread.turns.map(turn => [
        '我 · ' + dotTime(turn.createdAt), turn.text, '', '助理', turn.reply || turn.error || dotStates[turn.status],
      ].join('\n')).join('\n\n────────\n\n')
      const url = URL.createObjectURL(new Blob(['\ufeff', text], { type: 'text/plain;charset=utf-8' }))
      const link = document.createElement('a')
      link.href = url
      link.download = 'DSH-对话-' + thread.id.slice(0, 8) + '.txt'
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 10000)
    }

    function DotActivity({ item, openThread, remember, logs, cancel, blocked }) {
      const { turn } = item
      const summary = dotSummary(turn)
      const pending = ['queued', 'running'].includes(turn.status)
      const steps = [{ label: '任务已发起', detail: dotTime(turn.createdAt), state: 'succeeded' },
        { label: dotSource(turn), detail: turn.engine !== 'octop' ? 'WorkBuddyCode' : turn.channel === 'cloud' ? 'Octop · CNB 模型网关' : 'Octop · WorkBuddyCode',
          state: turn.status === 'queued' ? 'queued' : 'succeeded' },
        ...turnFiles(turn).map(path => ({ label: '已附加文件', detail: path, state: 'succeeded' })),
        ...(turn.timeline || []), ...(turn.steps || []).map(label => ({ label })),
        { label: pending ? (turn.stage || dotStates[turn.status]) : dotStates[turn.status],
          detail: pending && turn.percent != null ? turn.percent + '%' : dotTime(turn.finishedAt), state: turn.status }]
      return h('div', { className: 'dcnb-dot-detail' },
        h('h3', null, turn.text),
        h('p', null, dotStates[turn.status], ' · ', summary.length > 280 ? summary.slice(0, 280) + '…' : summary),
        h('div', { className: 'dcnb-dot-timeline' }, h('h3', null, '进度'),
          steps.map(({ label, detail, state, at }, index) => h('div', { key: index, className: 'dcnb-dot-step' },
            dotTick(state || 'succeeded'), h('div', null, h('strong', null, label),
              (detail || at) ? h('small', null, [detail, dotTime(at)].filter(Boolean).join(' · ')) : null)))),
        dotLine('link', '查看对话', '', openThread),
        turn.status === 'succeeded' ? dotLine('brain', '存入长期记忆', '编辑后保存', remember) : null,
        dotLine('download', '导出整段对话', 'TXT', () => exportConversation(item.thread)),
        turn.log ? dotLine('file', '执行日志', '', logs) : null,
        pending ? dotLine('close', '取消任务', '', cancel, blocked) : null)
    }

    function saveAssistantImage(url, name) {
      const link = document.createElement('a')
      link.href = url
      link.download = name
      link.click()
    }

    function AssistantViewer({ title, close, children }) {
      const ref = useRef(null)
      useEffect(() => { ref.current.showModal() }, [])
      return h('dialog', { ref, className: 'dcnb-don-viewer', 'aria-label': title,
        onKeyDown: e => e.stopPropagation(), onClose: close,
        onClick: e => { if (e.target === ref.current) ref.current.close() } },
        h('div', { className: 'dcnb-view-head' }, h('strong', null, title),
          dotButton('close', '关闭预览', () => ref.current.close())), children)
    }

    function RemoteHeader({ nav, title, hint, view, changing, switchMode, settings, save, unavailable }) {
      const [full, setFull] = useState(false)
      const [problem, setProblem] = useState('')
      const ref = useRef(null)
      useEffect(() => {
        const changed = () => setFull(document.fullscreenElement === ref.current?.closest('aside'))
        changed()
        document.addEventListener('fullscreenchange', changed)
        return () => document.removeEventListener('fullscreenchange', changed)
      }, [])
      const fullscreen = async () => {
        try {
          if (document.fullscreenElement) await document.exitFullscreen()
          else await ref.current.closest('aside').requestFullscreen()
        } catch { setProblem('当前客户端无法全屏显示') }
      }
      const waiting = view?.control === 'yielding'
      const locked = !view?.lease || changing
      const select = (mode, label) => {
        const selected = view?.control === mode && !(mode === 'agent' && unavailable)
        return h('button', { type: 'button', 'aria-pressed': selected,
          disabled: locked || (mode === 'user' && waiting),
          title: mode === 'user' ? '接管鼠标和键盘，暂停助理的浏览器和桌面操作' :
            unavailable ? '请先连接桌面操控工具' : '交还控制权，允许助理继续操作',
          onClick: () => {
            if (mode === 'agent' && unavailable && !waiting && view.control === 'agent') return settings()
            if (!selected) switchMode(mode === 'agent' ? 'release' : 'take')
          } }, label)
      }
      return h(React.Fragment, null,
        h('header', { className: 'dcnb-remote-head', ref },
          dotButton('back', '返回', nav.back),
          h('div', { className: 'dcnb-remote-title' }, h('strong', null, title),
            hint ? h('small', { title: hint }, hint) : null),
          view ? h('div', { className: 'dcnb-remote-switch', role: 'group', 'aria-label': '控制方式' },
            select('agent', 'Agent 操控'), select('user', '自己操控')) : null,
          save ? dotButton('download', '保存当前画面', save) : null,
          settings ? dotButton('settings', '桌面设置与权限', settings) : null,
          document.fullscreenEnabled ? dotButton(full ? 'shrink' : 'enlarge', full ? '退出全屏' : '全屏显示', fullscreen) : null,
          dotButton('close', '关闭详情', nav.close)),
        waiting || changing || problem ? h('div', { role: 'status', className: 'dcnb-remote-message' },
          problem || (waiting ? '等待当前操作完成后接管…' : '正在切换控制权…')) : null)
    }

    // Ignore letterboxing when translating pointer coordinates to the source frame.
    function remotePoint(img, e) {
      if (!img?.naturalWidth || !img.naturalHeight) return
      const rect = img.getBoundingClientRect()
      const scale = Math.min(rect.width / img.naturalWidth, rect.height / img.naturalHeight)
      const x = (e.clientX - rect.left - rect.width / 2) / (img.naturalWidth * scale) + 0.5
      const y = (e.clientY - rect.top - rect.height / 2) / (img.naturalHeight * scale) + 0.5
      if (x >= 0 && y >= 0 && x < 1 && y < 1) return { x, y }
    }

    function useRemoteViewport(disabled, limit = 1600) {
      const viewport = useRef(null)
      const size = useRef({})
      useEffect(() => {
        if (disabled || !viewport.current || typeof ResizeObserver === 'undefined') return
        const resize = new ResizeObserver(([entry]) => {
          const { width, height } = entry.contentRect
          if (width < 1 || height < 1) return
          const scale = Math.min(limit / Math.max(width, height), Math.max(1, 960 / width))
          size.current = { width: Math.max(320, Math.round(width * scale)), height: Math.max(240, Math.round(height * scale)) }
        })
        resize.observe(viewport.current)
        return () => resize.disconnect()
      }, [disabled, limit])
      return { viewport, size }
    }

    function CloudBrowser({ data, expand, desktop, nav }) {
      const { viewport, size } = useRemoteViewport(expand)
      const [view, setView] = useState({ state: 'starting' })
      const [attempt, setAttempt] = useState({ action: 'watch' })
      const { owner, org, space: { sn } } = data
      useEffect(() => {
        let stopped = false, timer, seq, failures = 0
        let action = attempt.action
        let enabling = action === 'enable'
        setView({ state: action === 'enable' ? 'installing' : 'starting' })
        const poll = async () => {
          if (document.hidden) { timer = window.setTimeout(poll, 1000); return }
          try {
            const next = await callApi('assistant.workspace', { owner, org, sn, command: 'browser', action, seq, ...size.current })
            if (stopped) return
            failures = 0
            action = 'watch'
            seq = next.seq
            const image = next.frame && 'data:image/jpeg;base64,' + next.frame
            // Older relays can drop back to "missing" after a completed install.
            // Stop here instead of silently showing the same install prompt again.
            if (next.state === 'installing') enabling = true
            if (enabling && ['missing', 'disabled'].includes(next.state)) {
              setView({ state: 'error', error: '启用后仍未检测到 Chromium。请保存助理工作区设置并重启工作区，使用预装镜像。' })
              return
            }
            if (next.state === 'live') enabling = false
            const progress = next.line && (next.line + (next.elapsed > 0 && next.state !== 'error' ? ' · ' + next.elapsed + ' 秒' : ''))
            setView(last => next.state !== 'live' ? { state: next.state, progress, installFailed: next.installFailed }
              : { state: 'live', image: image || last.image, host: next.host,
                  control: next.control, lease: next.lease, tabs: next.tabs, headless: next.headless })
            if (['starting', 'live', 'installing'].includes(next.state)) {
              timer = window.setTimeout(poll, next.state === 'live' ? 320 : next.state === 'starting' ? 900 : 2200)
            }
          } catch (error) {
            if (stopped) return
            if (++failures < 3) {
              setView({ state: 'reconnecting' })
              seq = undefined
              timer = window.setTimeout(poll, 1400)
            } else setView({ state: 'error', error: error.message })
          }
        }
        void poll()
        return () => { stopped = true; window.clearTimeout(timer) }
      }, [owner, org, sn, attempt])
      const imageRef = useRef(null)
      const queue = useRef(Promise.resolve())
      const current = useRef(null)
      const [changing, setChanging] = useState(false)
      const [issue, setIssue] = useState('')
      const manual = !expand && view.control === 'user' && !changing
      current.current = view.lease
      useEffect(() => () => { current.current = null }, [])
      const dispatch = (action, event) => {
        const lease = view.lease
        if (!lease || changing || (action === 'input' && !manual)) return
        setIssue('')
        if (!event) setChanging(true)
        queue.current = queue.current.then(async () => {
          if (current.current !== lease) return
          const accepted = await callApi('assistant.workspace', { owner, org, sn, command: 'browser', action, lease, event })
          if (!accepted.accepted) throw new Error('云浏览器未确认操作')
          if (!event) setView(last => last.lease === lease ? { ...last, control: null, lease: null } : last)
        }).catch(error => setIssue(error.message)).finally(() => { if (!event) setChanging(false) })
      }
      const input = event => dispatch('input', event)
      const point = (e, deltaY) => {
        const el = imageRef.current
        if (!manual || !el) return
        const position = remotePoint(el, e)
        if (!position) return
        const x = Math.floor(position.x * 1280)
        const y = Math.floor(position.y * 800)
        if (deltaY) input({ type: 'scroll', x, y, deltaY: Math.max(-1600, Math.min(1600, Math.round(deltaY))) })
        else { el.focus(); input({ type: 'click', x, y }) }
      }
      useEffect(() => {
        const el = imageRef.current
        if (!manual || !el) return
        let timer, dy = 0
        const wheel = e => {
          e.preventDefault()
          dy += e.deltaY * (e.deltaMode === 1 ? 24 : 1)
          if (!timer) timer = window.setTimeout(() => {
            if (Math.abs(dy) >= 1) point(e, dy)
            timer = null
            dy = 0
          }, 110)
        }
        el.addEventListener('wheel', wheel, { passive: false })
        return () => { el.removeEventListener('wheel', wheel); window.clearTimeout(timer) }
      }, [manual, view.lease])
      const keyDown = e => {
        if (e.nativeEvent.isComposing) return
        const key = e.key
        if (e.metaKey || e.ctrlKey || e.altKey) {
          if (key.toLowerCase() !== 'a' || e.altKey) return
          input({ type: 'keydown', key: 'a' })
        } else if (key.length === 1) input({ type: 'type', text: key })
        else if (['Backspace','Enter','Delete','Home','End','ArrowRight','ArrowLeft','ArrowUp','ArrowDown','Escape'].includes(key)) {
          input({ type: 'keydown', key })
        } else return
        e.stopPropagation()
        e.preventDefault()
      }
      const navigatePage = e => {
        e.preventDefault()
        const field = e.currentTarget.elements.address
        const url = field.value.trim()
        if (!url) return
        input({ type: 'navigate', url: url.includes('://') ? url : 'https://' + url })
        field.value = ''
      }
      const sendText = e => {
        e.preventDefault()
        const field = e.currentTarget.elements.entry
        if (field.value) input({ type: 'type', text: field.value })
        field.value = ''
      }
      const panel = !expand
      const labels = { starting: '正在连接云浏览器', reconnecting: '正在重新连接', installing: '正在准备 Chromium',
        disabled: '此工作区尚未启用 Chromium', missing: '此工作区需要安装 Chromium',
        legacy: '请先备份工作区文件，保存助理设置并重启工作区，以启用实时画面。',
        error: '云浏览器暂时无法连接' }
      const enable = ['disabled', 'missing'].includes(view.state)
      const mode = view.headless === true ? '后台浏览器' : view.headless === false ? '桌面窗口模式' : ''
      return h('div', { className: 'dcnb-cloud-window', 'data-live': !!view.image, 'data-manual': manual },
        panel ? h(RemoteHeader, { nav, title: '云浏览器', hint: [view.host, mode].filter(Boolean).join(' · '),
          view, changing, switchMode: dispatch,
          save: view.image ? () => saveAssistantImage(view.image, 'octop-browser.jpg') : null }) : null,
        panel && issue ? h('div', { className: 'dcnb-cloud-alert', role: 'alert' }, issue) : null,
        manual ? h('form', { className: 'dcnb-cloud-bar', onSubmit: navigatePage },
          dotButton('back', '后退', () => input({ type: 'goback' })),
          dotButton('forward', '前进', () => input({ type: 'goforward' })),
          dotButton('refresh', '重新加载', () => input({ type: 'reload' })),
          h('input', { name: 'address', autoComplete: 'off', className: 'dcnb-input', placeholder: view.host || '输入网址',
            'aria-label': '输入网址', maxLength: 2048 }),
          h('button', { className: 'dcnb-btn', type: 'submit' }, '前往'),
          dotButton('plus', '新建标签页', () => input({ type: 'tab_new' }))) :
          expand ? h('div', { className: 'dcnb-cloud-bar' }, h(DotIcon, { name: 'browser' }),
            h('span', null, view.host || '云浏览器'),
            view.image ? h('small', null, view.control === 'user' ? '手动控制' : '实时') : null) : null,
        manual && view.tabs?.length > 1 ? h('div', { className: 'dcnb-cloud-tabs' },
          view.tabs.map((tab, i) => h('button', { type: 'button', className: 'dcnb-btn', key: tab.id,
            'aria-pressed': tab.active, onClick: () => input({ type: 'tab_switch', tab_id: tab.id }) },
          tab.host || '标签页 ' + (i + 1)))) : null,
        h('div', { className: 'dcnb-cloud-screen', ref: viewport },
          view.image ? h('img', { src: view.image, ref: imageRef, alt: 'Octop 云浏览器实时画面', draggable: false,
            tabIndex: manual ? 0 : undefined, onClick: expand || (manual ? event => point(event) : undefined),
            onKeyDown: manual ? keyDown : undefined,
            onPaste: manual ? event => {
              event.preventDefault()
              const text = event.clipboardData.getData('text')
              if (text) input({ type: 'type', text })
            } : undefined }) :
            h('div', { role: 'status' }, h(DotIcon, { name: 'browser' }), h('span', null, view.error || view.progress || labels[view.state]),
              enable ? h('button', { type: 'button', onClick: () => setAttempt({ action: 'enable' }) },
                view.state === 'missing' ? '安装并启用 Chromium' : '启用 Chromium') : null,
              view.state === 'error' ? h('button', { type: 'button',
                onClick: () => setAttempt({ action: view.installFailed ? 'enable' : 'retry' }) },
                view.installFailed ? '重试启用' : '重新连接') : null,
              view.state === 'legacy' ? h('button', { type: 'button', onClick: desktop }, '查看远程桌面') : null)),
        manual ? h('form', { className: 'dcnb-cloud-bar', onSubmit: sendText },
          h('input', { name: 'entry', autoComplete: 'off', className: 'dcnb-input', 'aria-label': '发送文字到云浏览器',
            placeholder: '点击网页输入框后，在这里输入中文或粘贴文字', maxLength: 4096 }),
          h('button', { className: 'dcnb-btn', type: 'submit' }, '输入'),
          h('button', { className: 'dcnb-btn', type: 'button', onClick: () => input({ type: 'keydown', key: 'Enter' }) }, '回车'),
          h('button', { className: 'dcnb-btn', type: 'button', onClick: () => input({ type: 'keydown', key: 'Tab' }) }, 'Tab')) : null,
        expand ? h('button', { type: 'button', className: 'dcnb-cloud-open', onClick: expand }, '打开云浏览器') : null)
    }

    function AssistantDesktop({ request, nav, settings, agentReady }) {
      const { viewport, size } = useRemoteViewport(false, 1920)
      const [resolution, setResolution] = useState('')
      const [frame, setFrame] = useState('')
      const [error, setError] = useState('')
      const [view, setView] = useState({})
      const [changing, setChanging] = useState(false)
      const [attempt, setAttempt] = useState(0)
      const session = useRef('')
      const image = useRef(null)
      const click = useRef(null)
      const current = useRef(null)
      const queue = useRef(Promise.resolve())
      const manual = view.control === 'user' && !changing
      current.current = view.lease
      useEffect(() => {
        let alive = true, timer, poll, seq = 0, id
        const close = () => { if (id) void request('desktopClose', { session: id }).catch(() => {}) }
        async function stream() {
          try {
            id = (await request('desktopOpen')).session
            if (!alive) { close(); return }
            session.current = id
            async function read() {
              const result = await request('desktopFrame', { session: id, seq, ...size.current })
              if (!alive) return
              seq = result.seq
              if (result.frame) setFrame(result.frame)
              timer = window.setTimeout(() => void read().catch(failed), 310)
            }
            await read()
          } catch (e) { failed(e) }
        }
        function failed(e) {
          if (alive) { setError(e.message); setFrame(''); session.current = '' }
        }
        async function observe() {
          try {
            const state = await request('browser', { action: 'observe' })
            if (!alive) return
            setView(state)
            if (state.state === 'legacy' || state.state === 'error') return
          } catch (e) {
            if (!alive) return
            setView({})
            setError(e.message)
          }
          poll = window.setTimeout(observe, 850)
        }
        void observe()
        void stream()
        return () => {
          alive = false
          session.current = ''
          current.current = null
          window.clearTimeout(timer)
          window.clearTimeout(poll)
          window.clearTimeout(click.current)
          close()
        }
      }, [attempt])
      function dispatch(action, values) {
        const lease = view.lease
        if (changing || !lease || (values && (!manual || !session.current))) return
        if (!values) {
          window.clearTimeout(click.current)
          setChanging(true)
        }
        setError('')
        queue.current = queue.current.then(async () => {
          if (current.current !== lease) return
          if (values) return request('desktopInput', { session: session.current, lease, ...values })
          const result = await request('browser', { action, lease })
          if (!result.accepted) throw new Error('切换控制权失败')
          setView(last => last.lease === lease ? {} : last)
        }).catch(e => setError(e.message)).finally(() => { if (!values) setChanging(false) })
      }
      const send = values => dispatch('input', values)
      function point(e, type, right = false) {
        e.preventDefault()
        const position = remotePoint(image.current, e)
        if (!manual || !position) return
        const msg = { type, ...position, up: e.deltaY < 0, right }
        if (type === 'scroll') { send(msg); return }
        image.current.focus({ preventScroll: true })
        window.clearTimeout(click.current)
        if (e.detail === 2) send({ ...msg, type: 'dblclick' })
        else click.current = window.setTimeout(() => send(msg), 220)
      }
      useEffect(() => {
        const el = image.current
        if (!manual || !el) return
        let last = 0
        const wheel = e => {
          e.preventDefault()
          if (Date.now() - last < 100) return
          last = Date.now()
          point(e, 'scroll')
        }
        el.addEventListener('wheel', wheel, { passive: false })
        return () => el.removeEventListener('wheel', wheel)
      }, [manual, view.lease, !!frame])
      const keydown = e => {
        if (e.nativeEvent.isComposing || e.ctrlKey || e.metaKey || e.altKey) return
        if (e.key.length === 1) send({ type: 'type', text: e.key })
        else if (['Enter','Backspace','Escape','ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.key)) send({ type: 'key', key: e.key })
        else return
        e.stopPropagation()
        e.preventDefault()
      }
      const failure = error || (view.state === 'legacy' ? '请先备份文件，保存工作区设置并重启以使用控制权切换。'
        : view.state === 'error' ? '无法同步控制权' : '')
      return h('div', { className: 'dcnb-remote-desktop' },
        h(RemoteHeader, { nav, title: '远程桌面', settings, view, changing, switchMode: dispatch, unavailable: !agentReady,
          hint: !agentReady ? '助理工具未连接' : resolution,
          save: frame ? () => saveAssistantImage('data:image/jpeg;base64,' + frame, 'octop-desktop.jpg') : null }),
        failure ? h('div', { className: 'dcnb-remote-message', role: 'alert' }, failure,
          h('button', { className: 'dcnb-btn', onClick: () => { setError(''); setView({}); setAttempt(n => n + 1) } }, '重试')) : null,
        !agentReady && !manual ? h('div', { className: 'dcnb-remote-message' },
          h('button', { className: 'dcnb-btn', onClick: settings }, '配置助理的桌面权限与操控工具')) : null,
        h('div', { className: 'dcnb-remote-canvas', ref: viewport },
          frame ? h('img', { src: 'data:image/jpeg;base64,' + frame, draggable: false, alt: 'Octop 云端桌面', ref: image,
            onLoad: ({ currentTarget: img }) => setResolution(img.naturalWidth + ' × ' + img.naturalHeight),
            tabIndex: manual ? 0 : undefined, onKeyDown: manual ? keydown : undefined,
            onClick: e => point(e, 'click'), onContextMenu: e => point(e, 'click', true) })
            : !error ? h(Spinner, { label: '正在连接桌面…' }) : null),
        manual ? h('form', { className: 'dcnb-cloud-bar', onSubmit: e => {
          e.preventDefault()
          const field = e.currentTarget.elements.entry
          if (field.value) send({ type: 'type', text: field.value })
          field.value = ''
        } }, h('input', { className: 'dcnb-input', name: 'entry', autoComplete: 'off', placeholder: '输入到远程桌面', maxLength: 1000 }),
          h('button', { type: 'submit', className: 'dcnb-btn' }, '输入'),
          ['Enter', 'Tab', 'Escape', 'Backspace'].map(key => h('button', { className: 'dcnb-btn', type: 'button', key,
            onClick: () => send({ type: 'key', key }) }, { Enter: '回车', Escape: 'Esc', Backspace: '退格' }[key] || key))) : null)
    }

    // Adapted from Octop 1.0.3 OctopCard, InstalledSkillsTab and FileEditModal.
    // Use DSH's React and authenticated workspace calls. See LICENSE-octop.
    function octopTabs(options, current, change) {
      return h('div', { className: 'dcnb-ot-tabs' }, options.map(([id, text]) =>
        h('button', { type: 'button', key: id, 'aria-pressed': id === current, onClick: () => change(id) }, text)))
    }
    function octopEmpty(icon, label) {
      return h('div', { className: 'dcnb-ot-empty' }, h(DotIcon, { name: icon }), label)
    }
    function OctopCard({ name, id, icon, fallback = 'box', description, state, enabled, actions, children }) {
      const [expanded, expand] = useState(false)
      const long = description && description.length > 120
      return h('article', { className: 'dcnb-ot-card' },
        h('header', null, icon ? h('img', { className: 'dcnb-ot-logo', alt: '', src: icon, loading: 'lazy' })
          : h('span', { className: 'dcnb-ot-logo' }, h(DotIcon, { name: fallback })),
          h('div', null, h('strong', null, name), id && id !== name ? h('small', null, id) : null)),
        description ? h('p', null, long && !expanded ? description.slice(0,120) + '…' : description) : h('p'),
        children,
        h('footer', null, h('small', { 'data-enabled': !!enabled }, state),
          long ? h('button', { className: 'dcnb-btn', type: 'button', 'aria-expanded': expanded, onClick: () => expand(!expanded) },
            expanded ? '收起' : '详情') : null, actions))
    }
    function OctopCatalog({ rows, render, noun, filterable, tools, empty }) {
      const [query, search] = useState('')
      const [filter, choose] = useState('all')
      const [list, switchList] = useState(false)
      const on = rows.filter(r => r.enabled).length
      const filtered = rows.filter(r => (filter === 'all' || (filter === 'on') === !!r.enabled) &&
        [r.name, r.description, r.slug, r.id, r.kind].join(' ').toLowerCase().includes(query.toLowerCase().trim()))
      return h(React.Fragment, null,
        filterable ? octopTabs([['all','全部 ' + rows.length], ['on','已启用 ' + on], ['off','未启用 ' + (rows.length - on)]], filter, choose) : null,
        h('div', { className: 'dcnb-ot-toolbar' },
          h('input', { className: 'dcnb-input', type: 'search', 'aria-label': '搜索' + noun,
            placeholder: '搜索' + noun, value: query, onChange: e => search(e.target.value) }),
          h('small', null, filtered.length + ' 项'), tools,
          h('button', { type: 'button', className: 'dcnb-btn', onClick: () => switchList(!list) },
            h(DotIcon, { name: list ? 'grid' : 'panel' }), list ? '卡片' : '列表')),
        filtered.length ? h('div', { className: 'dcnb-ot-grid', 'data-list': list }, filtered.map(render))
          : octopEmpty('box', rows.length ? '没有匹配的' + noun : empty || '暂无' + noun))
    }

    function OctopEditor({ path, title, value, busy, text, setText, saved, save, back }) {
      const [mode, setMode] = useState('edit')
      const changed = text !== value.text
      const locked = busy || value.truncated
      return h('div', { className: 'dcnb-ot-guide' },
        h('div', { className: 'dcnb-ot-toolbar' }, h(DotIcon, { name: 'file' }), h('code', null, path),
          h('small', null, value.truncated ? '内容过长，仅供预览' : changed ? '尚未保存' : saved ? '已保存到 Octop' : '工作区文件')),
        octopTabs([['edit','编辑'],['preview','预览']], mode, setMode),
        mode === 'edit' ? h('textarea', { value: text, 'aria-label': title, maxLength: 48000, spellCheck: false,
          readOnly: locked, onChange: e => setText(e.target.value), onKeyDown: e => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
              e.preventDefault()
              if (changed && !locked) save()
            }
          } }) : h('div', { className: 'dcnb-ot-preview' }, text ? renderNpcMarkdown(text) : '暂无内容'),
        h('div', { className: 'dcnb-ot-footer' }, h('small', null, text.length.toLocaleString() + ' 字符'),
          h('button', { className: 'dcnb-btn', type: 'button', disabled: busy, onClick: back }, '取消'),
          h('button', { className: 'dcnb-assist-start', type: 'button', disabled: locked || !changed, onClick: save }, '保存到 Octop')))
    }

    function OctopUsage({ totals, items }) {
      const max = Math.max(1, ...items.map(r => Number(r.total_tokens)))
      return h(React.Fragment, null,
        h('p', { className: 'dcnb-muted' }, '近 30 天 · Octop 全部账号'),
        h('div', { className: 'dcnb-ot-figures' },
          [['模型调用','model_calls'],['输入 Token','input_tokens'],['输出 Token','output_tokens'],['总计 Token','total_tokens']].map(([label,k]) =>
            h('div', { key: k }, label, h('strong', null, Number(totals[k] || 0).toLocaleString())))),
        dotSection('模型用量'),
        items.length ? h('div', { className: 'dcnb-ot-box' }, items.map((r, i) =>
          h('div', { key: r.name }, h('div', { className: 'dcnb-row' }, h('strong', null, r.name), h('span', { className: 'dcnb-spacer' }),
            Number(r.total_tokens).toLocaleString() + ' Token'),
            h('div', { className: 'dcnb-ot-meter' }, h('i', { style: { width: 100 * r.total_tokens / max + '%',
              background: ['#4b74fa','#14a189','#9676e6','#e1a33e'][i % 4] } })))))
          : octopEmpty('chart', '暂无模型调用记录'))
    }

    function AssistantTools({ data, page, navigate, runtime, insert, back, nav }) {
      const { kind, title, item } = page
      const entryTop = useRef(null)
      const [value, setValue] = useState(null)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')
      const [note, setNote] = useState('')
      const [form, setForm] = useState({})
      const [pass, setPass] = useState('')
      const [hits, setHits] = useState(null)
      const [connected, setConnected] = useState(true)
      const [initial, setInitial] = useState(null)
      const { owner, org } = data
      const request = (command, args = {}) => callApi('assistant.workspace', { owner, org, sn: data.space.sn, command, item, role: page.role, ...args })
      const set = (key, val) => setForm(prev => ({ ...prev, [key]: val }))
      const field = (name, key, type = 'text', fallback = '') => h('label', { className: 'dcnb-orbit-field', key }, name,
        h(type === 'textarea' ? 'textarea' : 'input', {
          type: type === 'textarea' ? undefined : type, className: 'dcnb-input', value: form[key] ?? fallback,
          autoComplete: type === 'password' ? 'new-password' : 'off', onChange: e => set(key, e.target.value) }))
      const check = (name, key) => h('label', { className: 'dcnb-row' },
        h('input', { type: 'checkbox', checked: !!form[key], onChange: e => set(key, e.target.checked) }), name)
      const button = (name, fn, primary = false, disabled = false) => h('button', {
        type: 'button', className: primary ? 'dcnb-assist-start' : 'dcnb-btn', disabled: busy || disabled, onClick: fn,
      }, name)
      const hint = text => h('p', { className: 'dcnb-muted' }, text)
      const row = (key, name, desc, ...actions) => h('div', { key, className: 'dcnb-orbit-item' },
        h('strong', null, name), desc ? h('small', null, desc) : null,
        actions.length ? h('div', { className: 'dcnb-row' }, ...actions) : null)
      async function perform(fn) {
        if (busy) return
        setBusy(true); setError(''); setNote('')
        try { await fn() } catch (e) { setError(e.message) } finally { setBusy(false) }
      }
      const refresh = async () => setValue(kind === 'logs' ? await callApi('assistant.logs', { owner, org, item }) : await request(kind))
      const update = (command, args = {}, message = '已保存') => perform(async () => {
        await request(command, args)
        setNote(message); setForm({}); await refresh()
      })
      const remove = (name, command, id) => {
        if (window.confirm('确定删除「' + name + '」？此操作无法撤销。')) void update(command, { item: id, confirm: true }, '已删除')
      }
      useEffect(() => { void perform(refresh) }, [])
      useEffect(() => {
        const waiting = kind === 'cronRuns' && value?.items.some(r => ['queued','running','pending'].includes(r.status))
        const indexing = kind === 'kbDocs' && value?.items.some(r => ['processing','pending'].includes(r.status))
        if (busy || error || !(value?.busy || waiting || indexing)) return
        const timer = window.setTimeout(() => void perform(refresh), 3500)
        return () => window.clearTimeout(timer)
      }, [value, busy, error])
      useEffect(() => {
        if (!initial) return
        const timer = window.setTimeout(() => setInitial(null), 30000)
        return () => window.clearTimeout(timer)
      }, [initial])
      const items = value?.items || []
      function body() {
        if (!value) return null
        switch (kind) {
          case 'logs':
            return items.length ? items.map(r => h('div', { key: r.stage }, dotSection(r.stage), h('pre', null, r.text))) : hint('暂无日志')
          case 'cron':
            return h(React.Fragment, null,
              hint('Octop 管理账号 · ' + value.agent + ' · ' + value.zone + '。定时任务使用独立会话。'),
              items.map(r => row(r.id, r.name, (r.enabled ? '已启用' : '已暂停') + ' · ' + r.trigger + ' · ' + (r.model || '默认模型') + '\n' + r.prompt,
                button('记录', () => navigate({ kind: 'cronRuns', title: r.name, item: r.id, role: page.role })),
                button('立即运行', () => perform(async () => {
                  await request('cronRun', { item: r.id })
                  navigate({ kind: 'cronRuns', title: r.name, item: r.id, role: page.role })
                })),
                button(r.enabled ? '暂停' : '启用', () => update('cronToggle', { item: r.id, enabled: !r.enabled })),
                button('删除', () => remove(r.name, 'cronDelete', r.id)))),
              dotSection('新建每日任务'), field('任务名称', 'name'), field('执行时间', 'time', 'time', '09:00'),
              field('任务要求', 'prompt', 'textarea'), check('创建后启用', 'enabled'),
              hint('使用 ' + value.model + '，运行会消耗组织额度。'),
              button('创建定时任务', () => update('cronCreate', { ...form, time: form.time || '09:00' }, '已创建'), true, !form.name || !form.prompt))
          case 'cronRuns':
            return items.length ? items.map((r, i) => row(i, (dotStates[r.status] || r.status) + ' · ' +
              (r.started_at ? new Date(r.started_at * 1000).toLocaleString() : '等待执行'), r.error || r.summary)) : hint('暂无运行记录')
          case 'desktop':
            return h(React.Fragment, null,
              value.ready ? hint('已就绪 · ' + value.geometry)
                : value.busy ? h(Spinner, { label: (value.line || '正在准备桌面') + (value.elapsed ? ' · ' + value.elapsed + ' 秒' : '') })
                  : value.failed ? h(Banner, { tone: 'error' }, value.line) : hint(value.line || '云环境尚未安装桌面'),
              value.ready ? button('返回桌面', () => setConnected(true), true)
                : !value.busy && button(value.failed ? '重试启动桌面' : '安装并启动桌面', () => perform(async () => {
                  setValue(await request('desktopInstall'))
                }), true, !value.supported),
              dotSection('助理访问权限'),
              hint('NPC 和本地网关共用 Octop 的 dsh 账号。授权后可读取云桌面内容、操作键盘和鼠标。仅限当前工作区，不连接你的 Windows 桌面。'),
              value.admin ? row('access', 'dsh · 管理员', '管理员自带云桌面访问权限。') :
              value.access === null ? hint('无法核实 dsh 账号权限，请重新连接管理账号。') :
                row('access', value.access ? '已授权云桌面' : '未授权云桌面', data.space.repo,
                  button(value.access ? '撤销授权' : '授权 NPC 和本地网关', () => {
                    const args = { sn: data.space.sn, confirm: true }
                    if (value.access) return update('desktopAccess', { ...args, enabled: false }, '已撤销授权')
                    const connect = value.ready && value.remote
                    if (!window.confirm('允许 NPC 和本地网关查看并操作 ' + data.space.repo + ' 的 Octop 云桌面？' +
                        (connect ? '将在云端安装并连接电脑操控工具。' : ''))) return
                    void perform(async () => {
                      await request('desktopAccess', { ...args, enabled: true })
                      try {
                        if (connect) {
                          setNote('已授权，正在连接云桌面工具…')
                          await request('desktopTools', args)
                        }
                        setNote(connect ? '已授权并连接桌面工具' : '已授权，请启动桌面后连接工具')
                      } catch (e) {
                        setNote('账号已授权，请重试连接操控工具')
                        throw e
                      } finally { await refresh() }
                    })
                  }, !value.access)),
              value.access && value.ready ? row('tools', '电脑操控工具',
                !value.remote ? '尚未确认操控目标是 Octop 虚拟桌面' : value.missingSpi ? '云端缺少 at-spi2-core'
                  : !value.installed ? '尚未安装' : !value.controlReady ? '工具检测未通过' : value.bound ? '已连接助理' : '等待连接助理',
                value.remote && (!value.installed || !value.bound) ? button(value.installed ? '连接助理' : '安装并连接操控工具', () =>
                  update('desktopTools', { sn: data.space.sn, confirm: true }, '操控工具已连接助理')) : null) : null,
              button('刷新状态', () => perform(refresh)))
          case 'usage':
            return h(OctopUsage, value)
          case 'providers':
            return h(React.Fragment, null, button('选择助理模型与运行方式', runtime, true), hint('测试会发起一次模型请求，使用组织额度。'),
              h('details', null, h('summary', null, '添加 OpenAI 兼容服务'),
                hint('添加的模型由 Octop 管理。助理聊天使用本地网关或 NPC。'),
                field('服务名称（英文）', 'name'), field('HTTPS 接口地址', 'url'), field('模型 ID', 'model'), field('API Key', 'apiKey', 'password'),
                button('保存服务', () => update('providerCreate', form), true, !form.name || !form.url || !form.model || !form.apiKey)),
              items.map(r => h('div', { key: r.id }, dotSection(r.name),
                r.models.map(m => dotLine('brain', m.name || m.id, m.enabled === false ? '已停用' : '测试',
                  () => perform(async () => {
                    const result = await request('providerTest', { item: r.id, model: m.id })
                    setNote(m.id + (result.passed ? ' 连接正常' : ' 测试未通过'))
                  }), busy || m.enabled === false)))))
          case 'plugins':
            return h(OctopCatalog, { rows: items, noun: '插件', filterable: true,
              tools: button('插件市场', () => navigate({ kind: 'pluginMarket', title: '插件市场' }), true),
              render: r => h(OctopCard, { key: r.id, name: r.name, id: r.id, description: r.version && '版本 ' + r.version,
                state: r.loaded ? '已加载' : '未加载', enabled: r.loaded,
                actions: button(r.enabled ? '停用' : '启用', () => update('pluginToggle', { item: r.id, enabled: !r.enabled })) }) })
          case 'pluginMarket':
            return h(OctopCatalog, { rows: items, noun: '插件', render: r => h(OctopCard, {
              key: r.id, ...r, state: r.version, enabled: r.installed,
              actions: button(r.update_available ? '更新' : r.installed ? '已安装' : '安装', () => {
                if (window.confirm('安装 ' + r.name + ' ' + r.version + '？插件将在云环境中运行，请确认信任其来源。')) {
                  void update('pluginInstall', { item: r.id, version: r.version, confirm: true }, '安装完成')
                }
              }, false, r.installed && !r.update_available) }) })
          case 'experts':
            return h(React.Fragment, null,
              octopTabs([['mine','我的专家 ' + value.agents.length],['templates','专家模板 ' + items.length]],
                form.tab || 'mine', tab => setForm({ tab })),
              form.tab !== 'templates'
                ? h(OctopCatalog, { key: 'mine', rows: value.agents, noun: '专家', tools: button('新建角色', () => setForm({ tab: 'templates' }), true),
                  render: r => h(OctopCard, { key: r.agent_id, name: r.name, fallback: 'person', id: r.agent_id, description: r.default_model,
                    state: r.state === 'running' ? '运行中' : r.state === 'stopped' ? '已停止' : r.state, enabled: r.state === 'running',
                    actions: button('安排任务', () => navigate({ kind: 'cron', title: r.name + ' · 定时任务', role: r.agent_id })) }) })
                : form.item ? h('div', { className: 'dcnb-ot-box' }, h('strong', null, items.find(r => r.id === form.item)?.name),
                  field('角色名', 'name'), h('div', { className: 'dcnb-row' },
                    button('取消', () => setForm({ tab: 'templates' })),
                    button('创建角色', () => update('expertCreate', { item: form.item, name: form.name }), true, !form.name)))
                : h(OctopCatalog, { key: 'templates', rows: items, noun: '模板',
                  render: r => h(OctopCard, { key: r.id, ...r, state: '专家模板',
                    actions: button('使用此模板', () => setForm({ tab: 'templates', item: r.id, name: r.name })) }) }))
          case 'subCatalog':
            return h(OctopCatalog, { rows: items, noun: '子助理', render: r => h(OctopCard, {
              key: r.slug, ...r, id: r.slug, fallback: 'team', state: '子助理',
              actions: button('安装', () => perform(async () => {
                await request('installSubagent', { slug: r.slug }); back()
              })) }) })
          case 'account':
            return h(React.Fragment, null, row('account', value.display_name || value.username, value.username + ' · ' + value.role),
              button(initial ? '隐藏初始密码' : '查看初始密码', () => perform(async () => setInitial(initial ? null : await callApi('assistant.octopLogin', { owner, org })))),
              initial ? h('div', { className: 'dcnb-row' }, h('code', null, initial.password), h(CopyButton, { text: initial.password }), hint('30 秒后隐藏')) : null,
              dotSection('助理账号 · dsh'),
              hint(data.space.repo + ' · NPC 和本地网关共用此账号'),
              value.chatRole === 'admin' ? hint('已是 Octop 管理员，拥有当前实例的全部管理权限。') :
                value.chatRole === 'user' && value.role === 'admin' ?
                  row('chatRole', '普通用户', '管理员可管理用户、终端、插件、模型和远程桌面。仅在受信任的私有工作区开启。',
                    button('将 dsh 设为管理员', () => {
                      if (!window.confirm('将 ' + data.space.repo + ' 的 dsh 账号设为 Octop 管理员？NPC 和本地网关将共用完整管理权限，包括用户管理和终端访问。')) return
                      void update('accountPromote', { sn: data.space.sn, repo: data.space.repo, confirm: true }, '已确认 dsh 为管理员')
                    })) : hint('无法核实助理账号，请检查 Octop 管理账号。'),
              dotSection('修改 Octop 管理密码'), field('当前密码', 'oldPassword', 'password'), field('新密码，至少 12 位', 'newPassword', 'password'),
              field('再次输入新密码', 'repeat', 'password'), hint('密码由 Octop 管理，DSH 会话到期后需使用新密码连接。'),
              button('修改密码', () => { setInitial(null); void update('password', { oldPassword: form.oldPassword, newPassword: form.newPassword }) },
                true, !form.oldPassword || !form.newPassword || form.newPassword !== form.repeat))
          case 'knowledge':
            return value.ready ? h(React.Fragment, null, hint('检索已就绪 · ' + value.model),
              items.map(r => h('div', { className: 'dcnb-dot-file-row', key: r.id },
                dotLine('folder', r.name, r.doc_count + ' 篇', () => navigate({ kind: 'kbDocs', title: r.name, item: r.id })),
                button('删除', () => remove(r.name, 'kbDelete', r.id)))),
              field('知识库名称', 'name'), button('新建私有知识库', () => update('kbCreate', { name: form.name }), true, !form.name))
              : h(React.Fragment, null, hint(value.line || '需要下载约 90 MB 的中文向量模型并安装依赖。'),
                button('启用知识库', () => update('knowledgeSetup', {}, '正在准备知识库'), true, value.busy))
          case 'kbDocs':
            return h(React.Fragment, null, field('检索内容', 'query'),
              button('检索', () => perform(async () => setHits((await request('kbSearch', { query: form.query })).hits)), true, !form.query),
              hits?.length === 0 ? hint('没有匹配的内容') : null,
              hits?.map((r,i) => row(i, r.filename, r.text, button('引用到对话', () => insert(r.text)))),
              dotSection('文档'), items.length ? items.map(r => row(r.id, r.filename, ({ ready: '已索引', pending: '等待处理', processing: '处理中', failed: '索引失败' })[r.status] || r.status)) : hint('暂无文档'),
              field('文档名称', 'name'), field('正文', 'text', 'textarea'),
              button('添加文档', () => update('kbText', { name: form.name, text: form.text }, '已提交索引'), true, !form.name || !form.text))
          case 'connectors': {
            const entry = value.catalog.find(r => r.kind === form.kind)
            const tab = form.tab || (items.length ? 'mine' : 'catalog')
            return h(React.Fragment, null,
              octopTabs([['mine','已连接 ' + items.length],['catalog','添加连接器 ' + value.catalog.length]], tab,
                next => setForm({ tab: next })),
              tab === 'mine' ? h(OctopCatalog, { rows: items, noun: '连接器', key: 'connected',
                tools: button('添加连接器', () => setForm({ tab: 'catalog' }), true),
                render: r => h(OctopCard, { key: r.instance_id, name: r.display_name, id: r.kind,
                  icon: value.catalog.find(c => c.kind === r.kind)?.icon, fallback: 'link', description: r.shared ? '全部账号共享' : '仅管理账号可见',
                  state: r.usable ? '可用' : '待检查', enabled: r.usable, actions: h(React.Fragment, null,
                    button('测试', () => perform(async () => {
                      const result = await request('connectorTest', { item: r.instance_id })
                      setNote(result.passed ? '连接正常' : '连接失败，请检查服务授权')
                    })), r.can_manage ? button('移除', () => remove(r.display_name, 'connectorDelete', r.instance_id)) : null) }) })
              : !entry ? h(OctopCatalog, { rows: value.catalog, noun: '服务', key: 'catalog',
                render: r => h(OctopCard, { key: r.kind, ...r, fallback: 'link', id: r.kind,
                  state: r.fields.length ? '需要授权' : '可配置', actions: button('添加', () => {
                    setForm({ tab: 'catalog', kind: r.kind, name: r.name })
                    entryTop.current?.scrollIntoView({ block: 'nearest' })
                  }) }) })
              : h('div', { className: 'dcnb-ot-box' },
                  h('div', { className: 'dcnb-row' }, entry.icon ? h('img', { className: 'dcnb-ot-logo', alt: '', src: entry.icon }) : null,
                    h('strong', null, entry.name)), hint(entry.description), field('名称', 'name'),
                  entry.fields.map(f => field(f.label + (f.required ? ' *' : ''), 'arg-' + f.key, f.secret ? 'password' : 'text')),
                  check('允许本 Octop 实例的全部账号使用（含聊天助理）', 'share'),
                  hint('凭据仅保存在 Octop。第三方服务需要有效授权。'),
                  h('div', { className: 'dcnb-row' }, button('取消', () => setForm({ tab: 'catalog' })),
                    button('保存连接器', () => update('connectorAdd', { kind: entry.kind, name: form.name, share: !!form.share,
                      values: Object.fromEntries(entry.fields.map(f => [f.key, form['arg-' + f.key]])) }),
                      true, !form.name || entry.fields.some(f => f.required && !form['arg-' + f.key])))))
          }
        }
      }
      const remote = kind === 'desktop'
      if (remote && value?.ready && connected) return h(AssistantDesktop, {
        request, nav, settings: () => setConnected(false),
        agentReady: value.access && value.remote && value.controlReady && value.bound,
      })
      return h('div', { className: remote ? 'dcnb-remote-options dcnb-orbit' : 'dcnb-dot-detail dcnb-orbit', ref: entryTop },
        remote ? h(RemoteHeader, { nav, title: '远程桌面' }) : null,
        h('div', { className: 'dcnb-row' }, h('h3', null, remote ? '桌面设置与权限' : title), h('span', { className: 'dcnb-spacer' }), button('刷新', () => perform(refresh))),
        busy && !value?.busy ? h(Spinner, { label: '正在连接 Octop…' }) : null,
        error ? h(Banner, { tone: 'error' }, error) : note ? h('div', { role: 'status' }, note) : null,
        error.includes('重新连接') ? h('form', { onSubmit: e => {
          e.preventDefault(); void perform(async () => { await request('connect', { password: pass }); setPass(''); await refresh() })
        } }, h('input', { type: 'password', className: 'dcnb-input', placeholder: 'Octop 管理密码', value: pass, onChange: e => setPass(e.target.value) }),
        h('button', { className: 'dcnb-btn', disabled: busy || !pass }, '连接')) : null, body())
    }

    const turnFiles = turn => turn.files || (turn.file ? [turn.file] : [])
    // Only preview image files explicitly returned in this workspace. Never
    // resolve arbitrary URLs, absolute paths or files from a prior environment.
    function replyImages(turn, space) {
      if (turn.status !== 'succeeded' || !turn.sn || turn.sn !== space?.sn) return []
      const paths = []
      function include(path) {
        if (typeof path === 'string' && path.length <= 512 && paths.length < 4 && !paths.includes(path) &&
            /^outbound\/.+\.(png|jpe?g|webp|gif)$/i.test(path) &&
            path.split('/').every(p => p && !p.startsWith('.') && !/[\\:\x00-\x1f\x7f]/.test(p))) paths.push(path)
      }
      for (const path of turn.images || []) include(path)
      for (const match of (turn.reply || '').matchAll(/(?:^|[\s\x60"'(（：<])(?:\.\/)?(outbound\/(?:[\w\u4e00-\u9fff-]+\/)*[\w\u4e00-\u9fff.-]+\.(?:png|jpe?g|webp|gif))(?=$|[\s\x60"')），。,>])/gi)) {
        include(match[1])
      }
      return paths
    }
    const attachmentName = path => path.split('/').at(-1).replace(/^[0-9a-f]{8}-[0-9a-f]-/, '')
    const photoType = path => {
      const ext = path.split('.').at(-1).toLowerCase()
      return ['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif', 'bmp'].includes(ext) ? 'image/' + (ext === 'jpg' ? 'jpeg' : ext) : ''
    }
    async function uploadWorkspaceFile(request, file, progress) {
      if (!file?.size || file.size > 8388608) throw new Error('请选择 8 MB 以内的非空文件')
      let uploadId
      for (let offset = 0; offset < file.size; offset += 122880) {
        const bytes = new Uint8Array(await file.slice(offset, offset + 122880).arrayBuffer())
        let raw = ''
        for (let i = 0; i < bytes.length; i += 8192) raw += String.fromCharCode(...bytes.subarray(i, i + 8192))
        const result = await request('upload', { offset, size: file.size, name: file.name, content: btoa(raw), uploadId })
        if (result.path) return result.path
        uploadId = result.uploadId
        progress?.(Math.floor((offset + bytes.length) / file.size * 100))
      }
      throw new Error('上传未完成，请重试')
    }
    // 右侧详情栏宽度：拖拽分隔条调整，按账号保存到 DSH 的 UI 状态里。
    function panelWidthBounds(host) {
      const total = host?.getBoundingClientRect?.().width || 0
      if (!total) return { min: 280, max: 1100 }
      const min = Math.max(220, Math.min(360, Math.round(total * 0.32)))
      return { min, max: Math.max(min, Math.round(total - Math.min(420, total * 0.45))) }
    }
    function clampPanelWidth(width, host) {
      const { min, max } = panelWidthBounds(host)
      return Math.round(Math.min(max, Math.max(min, width)))
    }
    function PanelResizer({ width, onChange, onCommit }) {
      const start = useRef(null)
      const latest = useRef(width)
      latest.current = width
      useEffect(() => () => { start.current = null }, [])
      const limit = (clientX, host) => {
        const box = host?.getBoundingClientRect()
        if (!box || !box.width) return width
        return clampPanelWidth(box.right - clientX + 4, host)
      }
      const onPointerDown = event => {
        if (event.button !== undefined && event.button !== 0) return
        const host = event.currentTarget.closest('.dcnb-assist')
        if (!host) return
        event.preventDefault()
        start.current = { host, pointer: event.pointerId }
        host.dataset.resizing = '1'
        event.currentTarget.setPointerCapture?.(event.pointerId)
      }
      const onPointerMove = event => {
        if (!start.current) return
        event.preventDefault()
        onChange(limit(event.clientX, start.current.host))
      }
      const finish = event => {
        if (!start.current) return
        const { host } = start.current
        if (event?.pointerId !== undefined && event.pointerId !== start.current.pointer) return
        start.current = null
        if (host) delete host.dataset.resizing
        const finalWidth = event?.clientX !== undefined && host
          ? limit(event.clientX, host) : latest.current
        latest.current = finalWidth
        onChange(finalWidth)
        onCommit(finalWidth)
      }
      const reset = () => {
        const host = start.current?.host
        if (!host) return
        start.current = null
        delete host.dataset.resizing
        onCommit(latest.current)
      }
      const onKeyDown = event => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
        event.preventDefault()
        const host = event.currentTarget.closest('.dcnb-assist')
        const { min, max } = panelWidthBounds(host)
        if (event.key === 'Home') { onChange(max); onCommit(max); return }
        if (event.key === 'End') { onChange(min); onCommit(min); return }
        const step = event.shiftKey ? 48 : 16
        const next = clampPanelWidth(width + (event.key === 'ArrowLeft' ? step : -step), host)
        onChange(next)
        onCommit(next)
      }
      return h('div', {
        className: 'dcnb-dot-resizer', role: 'separator', tabIndex: 0, 'aria-orientation': 'vertical',
        'aria-label': '调整右侧面板宽度', 'aria-valuemin': panelWidthBounds(null).min,
        'aria-valuemax': panelWidthBounds(null).max, 'aria-valuenow': width,
        title: '拖拽调整右侧面板宽度',
        onPointerDown, onPointerMove, onPointerUp: finish, onPointerCancel: finish, onLostPointerCapture: finish,
        onBlur: reset, onKeyDown, onDoubleClick: () => { onChange(0); onCommit(0) },
      })
    }
    function DonAttachment({ path, data, onClick, remove, source, output, loaded }) {
      const [failed, setFailed] = useState(false)
      const [large, setLarge] = useState(false)
      const [retry, setRetry] = useState(0)
      const button = useRef(null)
      const [image, setImage] = useState('')
      const name = attachmentName(path)
      const mime = photoType(path)
      useEffect(() => {
        if (!mime) return
        let disposed = false
        let url
        const preview = async () => {
          let blob = source
          if (!blob) {
            const file = await callApi('assistant.workspace', { owner: data.owner, org: data.org, sn: data.space?.sn, command: 'download', path })
            if (disposed) return
            blob = new Blob([Uint8Array.from(atob(file.content), c => c.charCodeAt(0))], { type: mime })
          }
          url = URL.createObjectURL(blob)
          setImage(url)
        }
        const start = () => { void preview().catch(() => { if (!disposed) setFailed(true) }) }
        let observer
        if (output && typeof IntersectionObserver !== 'undefined') {
          observer = new IntersectionObserver(entries => {
            if (entries.some(row => row.isIntersecting) && !disposed) { observer.disconnect(); start() }
          }, { rootMargin: '300px' })
          observer.observe(button.current)
        } else start()
        return () => { disposed = true; observer?.disconnect(); if (url) URL.revokeObjectURL(url) }
      }, [path, data.org, data.owner, data.space?.sn, source, output, retry])
      const title = (remove ? '移除附件 ' : '查看附件 ') + name
      if (output) return h(React.Fragment, null,
        h('button', { type: 'button', ref: button, className: 'dcnb-don-output', title, 'aria-label': title,
          onClick: () => {
            if (failed) { setFailed(false); setImage(''); setRetry(n => n + 1) }
            else if (image) setLarge(true)
          } }, image && !failed ? h('img', { src: image, alt: name, onLoad: loaded, onError: () => setFailed(true) })
            : h('span', null, failed ? '图片未能加载，点击重试 · ' + name : '正在加载图片…')),
        large ? h(AssistantViewer, { title: name, close: () => setLarge(false) },
          h('img', { className: 'dcnb-don-photo', src: image, alt: name }),
          h('div', { className: 'dcnb-view-foot' }, h('button', { type: 'button', onClick: () => saveAssistantImage(image, name) }, '下载原图'))) : null)
      return h('button', { type: 'button', className: 'dcnb-don-chip', onClick, title, 'aria-label': title },
        image ? h('img', { src: image, alt: name, onError: () => setImage('') }) : h(DotIcon, { name: 'file' }),
        h('span', null, name), remove ? h(DotIcon, { name: 'close' }) : null)
    }
    function DotWorkspace({ data, page, navigate, attach, back }) {
      const [value, setValue] = useState(null)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')
      const [text, setText] = useState('')
      const [pass, setPass] = useState('')
      const [saved, setSaved] = useState(false)
      const upload = useRef(null)
      const { kind, path = '', title } = page
      const request = (command, args = {}) => callApi('assistant.workspace', { owner: data.owner, org: data.org, command, ...args })
      async function perform(fn) {
        setBusy(true)
        setError('')
        try { await fn() } catch (err) { setError(err.message) } finally { setBusy(false) }
      }
      async function load() {
        const result = kind === 'read' && photoType(path)
          ? { image: 'data:' + photoType(path) + ';base64,' + (await request('download', { path })).content }
          : await request(kind === 'guide' ? 'read' : kind, { path })
        setValue(result)
        setText(result.text || '')
      }
      useEffect(() => { void perform(load) }, [])
      async function uploadFile(file) {
        await uploadWorkspaceFile(request, file)
        if (path === 'uploads') await load()
        else navigate({ kind: 'tree', path: 'uploads', title: '已上传' })
      }
      async function download(file) {
        const result = await request('download', { path: file })
        const bytes = Uint8Array.from(atob(result.content), char => char.charCodeAt(0))
        const link = document.createElement('a')
        link.href = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }))
        link.download = file.split('/').at(-1)
        link.click()
        window.setTimeout(() => URL.revokeObjectURL(link.href), 10000)
      }
      const items = value?.items || []
      return h('div', { className: 'dcnb-dot-detail' },
        kind !== 'tree' ? h('h3', null, title || path.split('/').at(-1)) : null,
        kind === 'tree' ? h(React.Fragment, null,
          h('input', { type: 'file', ref: upload, hidden: true, onChange: e => {
            const file = e.target.files[0]
            e.target.value = ''
            if (file) void perform(() => uploadFile(file))
          } }),
          h('div', { className: 'dcnb-row' },
            h('span', { className: 'dcnb-muted', style: { flex: 1 } }, path || '文件'),
            dotButton('upload', '上传文件', () => upload.current?.click(), { disabled: busy })),
          value && !items.length ? h('p', null, '暂无文件') : null,
          items.map(item => {
            const name = item.path.split('/').at(-1)
            return h('div', { key: item.path, className: 'dcnb-dot-file-row' },
              dotLine(item.dir ? 'folder' : 'file', item.path === 'outbound' ? '输出文件' : item.path === 'uploads' ? '已上传' : name,
                item.dir ? '' : Math.ceil(item.size / 1024) + ' KB',
                () => navigate({ kind: item.dir ? 'tree' : 'read', path: item.path, title: name })),
              item.dir ? null : dotButton('download', '下载 ' + name, () => perform(() => download(item.path)), { disabled: busy }))
          })) : null,
        kind === 'read' ? h(React.Fragment, null,
          dotLine('download', '下载文件', '', () => perform(() => download(path)), busy),
          dotLine('plus', '附加到对话', '', () => attach(path), busy),
          value?.image ? h('img', { className: 'dcnb-don-photo', src: value.image, alt: title }) :
          value ? h('pre', null, text, value.truncated ? '…' : '') : null) : null,
        kind === 'guide' && value ? h(OctopEditor, { path, title, value, busy, text, saved, back,
          setText: next => { setText(next); setSaved(false) },
          save: () => perform(async () => {
            await request('save', { path, text, original: value.text })
            setValue({ text }); setSaved(true)
          }) }) : null,
        (kind === 'skills' || kind === 'subagents') && value ? h(OctopCatalog, {
          rows: items, filterable: kind === 'skills', noun: kind === 'skills' ? '技能' : '子助理',
          tools: kind === 'subagents' ? h('button', { className: 'dcnb-assist-start', onClick: () => navigate({ kind: 'subCatalog', title: '子助理目录' }) }, '安装子助理') : null,
          render: item => h(OctopCard, { ...item, key: item.slug, id: item.slug, name: item.name || item.slug,
            state: kind === 'skills' ? item.enabled ? '已启用' : '未启用' : '已安装', enabled: kind !== 'skills' || !!item.enabled,
            actions: kind === 'skills' ? h('input', { type: 'checkbox', className: 'dcnb-ot-switch', role: 'switch',
              'aria-label': item.name || item.slug, checked: !!item.enabled, disabled: busy,
              onChange: () => perform(async () => {
                await request('skill', { slug: item.slug, enabled: !item.enabled })
                await load()
              }) }) : null }) }) : null,
        busy ? h(Spinner, { label: '正在连接 Octop…' }) : null,
        error ? h(Banner, { tone: 'error' }, error,
          h('button', { className: 'dcnb-btn', disabled: busy, onClick: () => perform(load) }, '重新加载')) : null,
        error.includes('重新连接') ? h('form', { onSubmit: e => {
          e.preventDefault()
          void perform(async () => {
            await request('connect', { password: pass })
            setPass('')
            await load()
          })
        } }, h('input', { type: 'password', className: 'dcnb-input', placeholder: 'Octop 管理密码', value: pass,
          onChange: e => setPass(e.target.value) }),
        h('button', { className: 'dcnb-btn', disabled: busy || !pass }, '连接')) : null)
    }
    function workspacePhase(space, pollError) {
      if (pollError) return { phase: 'warning', label: '暂时无法更新工作区状态' }
      if (space.operation) return { phase: 'loading', label: space.operation }
      if (space.error) return { phase: 'warning', label: '工作区操作失败' }
      if (space.status === 'stopping') return { phase: 'loading', label: '正在停止工作区' }
      if (!space.enabled || space.status === 'stopped') return { phase: 'idle', label: '工作区已停止' }
      if (space.status !== 'running') {
        const stages = {
          pending: '正在等待云环境资源', queued: '工作区正在排队', waiting: '正在等待工作区实例',
          starting: '正在启动工作区', creating: '正在创建工作区', preparing: '正在准备工作区',
        }
        return { phase: 'loading', label: stages[space.status] || '正在确认工作区状态' }
      }
      if (space.sn && space.sn === space.pendingSn) return { phase: 'warning', label: '等待重启工作区以应用设置' }
      if (!space.octop) return { phase: 'ready', label: '工作区已就绪' }
      if (space.octopUrl) return { phase: 'ready', label: '工作区和 Octop 已就绪' }
      if (space.octopIssue) return { phase: 'warning', label: 'Octop 连接异常，正在重试', detail: space.octopIssue }
      const stages = {
        starting: '正在启动 Octop', installing: '正在安装 Octop', initializing: '正在初始化 Octop',
        loading: '正在加载 Octop 助理', connecting: '正在连接 Octop', ready: '正在确认 Octop 连接',
      }
      return { phase: 'loading', label: stages[space.octopPhase] || '正在启动 Octop',
        detail: space.octopRetrySince != null ? '正在等待服务就绪，将自动重试' : undefined }
    }

    function AssistantGatewayCheck({ data, model, disabled }) {
      const [result, setResult] = useState(null)
      async function check() {
        setResult({ pending: true })
        try {
          const { latency } = await callApi('assistant.workspace', { owner: data.owner, org: data.org,
            sn: data.space.sn, command: 'providerCloudTest', model })
          setResult({ message: '模型已响应' + (latency == null ? '' : ' · ' + latency + ' ms') })
        } catch (error) {
          setResult({ error: error.message })
        }
      }
      return h(React.Fragment, null,
        dotLine('link', '测试本地网关', result?.pending ? '正在检测…' : '发送一次短请求', check, disabled || result?.pending),
        result?.error ? h(Banner, { tone: 'error' }, result.error)
          : result?.message ? h('div', { className: 'dcnb-muted', role: 'status' }, result.message) : null)
    }

    function WorkspaceStatus({ space, pollError }) {
      const { phase, label, detail } = workspacePhase(space, pollError)
      return h('div', { className: 'dcnb-workspace-status', 'data-phase': phase, role: 'status', 'aria-atomic': true },
        h('div', null, label, detail ? h('small', null, detail) : null))
    }

    function AssistantTab({ status, ui, updateUi }) {
      const [data, setData] = useState(null)
      const [orgs, setOrgs] = useState([])
      const [error, setError] = useState('')
      const [pollError, setPollError] = useState('')
      const [busy, setBusy] = useState(false)
      // null always selects the primary conversation, independent of recency.
      const drafts = useRef(new Map())
      const [selected, setSelected] = useState(null)
      const [draft, setDraft] = useState('')
      const scroller = useRef(null)
      const followReply = useRef(true)
      const lastSent = useRef(null)
      const sentKeys = useRef(new Map())
      const picker = useRef(null)
      const [posting, setPosting] = useState(null)
      const [files, setFiles] = useState([])
      const [uploading, setUploading] = useState('')
      const [dragging, setDragging] = useState(false)
      const storedWidth = Number(ui?.assistant?.panelWidth)
      const savedPanelWidth = Number.isFinite(storedWidth) && storedWidth >= 240 ? Math.min(1600, Math.round(storedWidth)) : 0
      const [panelWidth, setPanelWidth] = useState(savedPanelWidth)
      useEffect(() => {
        if (savedPanelWidth && savedPanelWidth !== panelWidth) setPanelWidth(savedPanelWidth)
      }, [savedPanelWidth])
      const panelWidthRef = useRef(panelWidth)
      panelWidthRef.current = panelWidth
      const assistantRef = useRef(null)
      useEffect(() => {
        const host = assistantRef.current
        if (!host || typeof ResizeObserver === 'undefined') return
        const observer = new ResizeObserver(() => {
          if (!panelWidthRef.current) return
          const next = clampPanelWidth(panelWidthRef.current, host)
          if (next !== panelWidthRef.current) {
            panelWidthRef.current = next
            setPanelWidth(next)
          }
        })
        observer.observe(host)
        return () => observer.disconnect()
      }, [])
      const compose = useRef(null)
      const generation = useRef(0)
      const running = useRef(false)
      const space = data?.space
      const identity = useAssistantName(data?.owner, data?.org)
      const threads = space?.threads ?? []
      const main = space?.mainThread === undefined ? threads[0]?.id : space.mainThread
      const thread = threads.find(row => row.id === (selected ?? main))
      const checkedAt = useRef()
      checkedAt.current = space?.checkedAt
      const runningChats = threads.filter(row => row.turns.length && !['succeeded', 'failed', 'canceled'].includes(row.turns.at(-1).status))
      const active = runningChats[0]
      const currentActive = runningChats.includes(thread)
      const otherActive = runningChats.find(t => t !== thread)
      const live = space?.status === 'running'
      const ready = live && space.enabled && (!space.octop || !!space.octopUrl)
      const channel = space?.octop ? space.channel ?? 'npc' : 'npc'
      const directNpc = live && space.enabled && space.octop && !space.octopUrl && channel === 'npc' && !!space.octopIssue
      const cloudModel = space?.cloudModel ?? data?.defaults.model ?? 'deepseek-v4.1-flash'
      const blocked = busy || space?.busy || !!uploading
      const locked = blocked || !!active
      const sendLocked = blocked || !!active
      const syncLabel = { synced: '已同步', edited: '有本地修改，已暂停同步', pending: '同步待重试', starting: '正在同步' }
      const stateLabel = { running: '运行中', stopped: '已停止', starting: '启动中', stopping: '停止中', waiting: '等待启动' }

      useEffect(() => {
        if (!status?.loggedIn) return
        let alive = true
        void callApi('cloud.orgs', {}).then(result => {
          if (!alive) return
          setOrgs(result.items ?? [])
          if (!result.ok) setError(result.reason || '无法读取组织')
        }).catch(failure => { if (alive) setError(failure.message) })
        void callApi('assistant.state', {}).then(result => {
          if (alive) setData(result)
        }).catch(failure => { if (alive) setError(failure.message) })
        return () => { alive = false; generation.current++ }
      }, [status?.loggedIn])

      async function action(op, values = {}) {
        if (running.current) return
        running.current = true
        generation.current++
        setBusy(true)
        setError('')
        setPollError('')
        try {
          const result = await callApi('assistant.' + op, { owner: data.owner, org: data.org, ...values })
          if (op === 'send') {
            lastSent.current.id = result.space.threads[0].turns.at(-1).taskId
            sentKeys.current.set(lastSent.current.id, lastSent.current.key)
          }
          setData(result)
          if (op === 'configure') { setFiles([]); open('运行') }
          if (op === 'state' || op === 'send') {
            if (op === 'state') { setSelected(null); drafts.current.clear() }
            // A send can finish after the user has navigated to a different panel.
            if (op === 'state') open('自定义', { kind: 'settings' })
            setDraft('')
            setFiles([])
          }
          return result
        } catch (failure) {
          setError(failure.message)
        } finally {
          if (op === 'send') setPosting(null)
          setBusy(false)
          running.current = false
        }
      }

      useEffect(() => {
        if (!space || busy || uploading) return
        const version = generation.current
        let alive = true
        const changing = !['running', 'stopped', 'waiting'].includes(space.status)
        const loadingOctop = live && space.enabled && space.octop && !space.octopUrl && space.sn !== space.pendingSn
        let timer, retrySince
        async function poll() {
          if (running.current || version !== generation.current) return
          const op = space.busy ? 'state' : active ? 'progress' :
            space.octop && live && Date.now() - Date.parse(checkedAt.current) < 55000 ? 'state' : space.configured ? 'check' : 'state'
          try {
            const next = await callApi('assistant.' + op, { owner: data.owner, org: data.org })
            retrySince = undefined
            if (alive && version === generation.current) { setData(next); setPollError('') }
          } catch (failure) {
            // The host may also return a transient 5xx for a background
            // status read. Never filter user actions or chat progress.
            const startup = loadingOctop && !space.octopReadyOnce && !active && !space.error &&
              /^(?:接口返回非 JSON（)?HTTP\s+(?:500|502|503|504)\b/.test(failure.message)
            if (startup) retrySince ??= Date.now()
            else retrySince = undefined
            if (alive && version === generation.current) {
              setPollError(startup && Date.now() - retrySince < 180000 ? '' : failure.message)
            }
          }
          if (alive) timer = window.setTimeout(poll, space.busy ? 1800 : active ? 1900 : loadingOctop ? 2500 : changing ? 4500 : space.octop ? 8000 : 60000)
        }
        if (active || (space.configured && (space.enabled || space.status !== 'stopped')) || space.busy) {
          timer = window.setTimeout(poll, space.busy ? 1400 : active ? 1300 : loadingOctop ? 1800 : changing ? 3500 : space.octop ? 5000 : space.status === 'waiting' ? 15000 : 30000)
        }
        return () => { alive = false; window.clearTimeout(timer) }
      }, [data?.org, space?.busy, space?.configured, space?.enabled, space?.octop, space?.status, space?.octopUrl, space?.octopReadyOnce, space?.error, space?.sn, space?.pendingSn, active?.id, busy, uploading])

      useEffect(() => {
        followReply.current = true
      }, [thread?.id, posting])
      useEffect(() => {
        const element = scroller.current
        if (!element || !followReply.current) return
        const smooth = (posting || (lastSent.current && lastSent.current.id === thread?.turns.at(-1)?.taskId))
          && !window.matchMedia('(prefers-reduced-motion: reduce)').matches
        element.scrollTo({ top: element.scrollHeight, behavior: smooth ? 'smooth' : 'auto' })
      }, [posting, thread?.id, thread?.turns.length, thread?.turns.at(-1)?.reply, thread?.turns.at(-1)?.browser, thread?.turns.at(-1)?.status])

      const [panel, setPanel] = useState(null)
      const [pages, setPages] = useState([])
      const panelBody = useRef(null)
      const page = pages.at(-1)
      const open = (tab, detail) => { setPanel(tab); setPages(detail ? [detail] : []) }
      const navigate = next => setPages(current => [...current, next])
      const back = () => setPages(current => current.slice(0, -1))
      useEffect(() => { if (panelBody.current) panelBody.current.scrollTop = 0 }, [panel, page])
      if (!status?.loggedIn) return h(Banner, { tone: 'error' }, '请先在「账号」页登录 CNB')
      if (!data) return error ? h(Banner, { tone: 'error' }, error) : h(Spinner, { label: '正在读取工作区…' })
      const organizations = [...new Set([...orgs.map(item => item.slug), ...data.configured.map(item => item.org)])]
      const activities = threads.flatMap(thread => thread.turns.map(turn => ({ thread, turn })))
        .sort((a, b) => Date.parse(b.turn.createdAt) - Date.parse(a.turn.createdAt))
      const activity = activities.find(item => item.turn.taskId === page?.taskId)
      const selectThread = (id, taskId) => {
        if (posting || uploading) return
        const next = id === main ? null : id
        if (next !== selected) {
          const key = chat => JSON.stringify([data.owner, data.org, chat])
          drafts.current.set(key(selected), { draft, files, sn: space.sn })
          const saved = drafts.current.get(key(next))
          setSelected(next)
          setDraft(saved?.draft || '')
          setFiles(saved && saved.sn === space.sn ? saved.files : [])
          drafts.current.delete(key(next))
        }
        if (taskId) open(null)
        if (taskId) window.requestAnimationFrame(() => document.getElementById('dot-turn-' + taskId)?.scrollIntoView({ block: 'center' }))
      }
      const history = () => {
        const rows = threads.filter(row => row.turns.length).slice().sort((a, b) =>
          Date.parse(b.turns.at(-1).createdAt || 0) - Date.parse(a.turns.at(-1).createdAt || 0))
        return h('div', { className: 'dcnb-history-list', 'aria-label': '对话历史列表' },
          h('p', { className: 'dcnb-history-summary' }, rows.length ? rows.length + ' 段对话 · 按最近时间排列' : '对话将在此保留'),
          !rows.length ? h('p', { className: 'dcnb-history-empty' }, '暂无历史对话') : null,
          rows.map(row => {
            const current = thread?.id === row.id
            const last = row.turns.at(-1)
            const date = new Date(last.createdAt)
            const when = Number.isFinite(date.getTime()) ? date.toLocaleString('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) : ''
            const title = String(row.turns[0]?.text || row.title || '对话').trim().slice(0, 80) || '对话'
            return h('button', { key: row.id, type: 'button', className: 'dcnb-history-row', 'aria-current': current ? 'true' : undefined,
              disabled: !!posting || !!uploading, title, onClick: () => { selectThread(row.id); open(null) } },
              h(DotIcon, { name: 'chat' }), h('span', null, h('strong', null, title),
                h('small', null, [when, row.turns.length + ' 轮', runningChats.includes(row) ? '进行中' : current ? '当前对话' : ''].filter(Boolean).join(' · '))),
              h(DotIcon, { name: current ? 'check' : 'forward' }))
          }))
      }
      const openActivity = turn => open('活动', { kind: 'activity', taskId: turn.taskId })
      const send = () => {
        if (sendLocked || !(ready || directNpc) || running.current || (!draft.trim() && !files.length)) return
        if (directNpc && files.length) { setError('独立 NPC 不支持附件，请等待 Octop 上线'); return }
        if (directNpc && !window.confirm('Octop 尚未就绪。使用独立 NPC 处理这条纯文本消息并消耗组织额度？')) return
        const paths = files.map(f => f.path)
        const local = { taskId: 'sending-' + Date.now(), text: draft.trim(), files: paths, status: 'queued' }
        lastSent.current = { key: local.taskId, id: local.taskId }
        setPosting(local)
        void action('send', { text: draft, thread: thread?.id, lane: selected === null ? 'main' : 'side', channel, model: cloudModel, files: paths,
          surface: surface ? page.kind : undefined, directNpc })
      }
      async function addFiles(list) {
        if (!list.length || uploading || running.current) return
        setError('')
        if (!space?.octopUrl) { setError('请先在工作区设置中启用并启动 Octop'); return }
        if (list.length + files.length > 6) { setError('每条消息最多附加 6 个文件'); return }
        if (list.some(f => !f.size || f.size > 8388608)) { setError('请选择 8 MB 以内的非空文件'); return }
        const request = (command, args) => callApi('assistant.workspace',
          { owner: data.owner, org: data.org, command, sn: space.sn, ...args })
        running.current = true
        generation.current++
        try {
          for (const file of list) {
            const progress = percent => setUploading(file.name + ' · ' + percent + '%')
            progress(0)
            const path = await uploadWorkspaceFile(request, file, progress)
            setFiles(last => [...last, { path, source: photoType(path) ? file : undefined }])
          }
          compose.current?.focus()
        } catch (failure) { setError(failure.message) } finally {
          setUploading('')
          running.current = false
        }
      }
      const draggingFiles = e => Array.from(e.dataTransfer.types).includes('Files')
      const dropProps = {
        onDragOver: e => {
          if (!draggingFiles(e)) return
          e.preventDefault()
          e.dataTransfer.dropEffect = busy || uploading ? 'none' : 'copy'
          setDragging(true)
        },
        onDragLeave: e => { if (!e.currentTarget.contains(e.relatedTarget)) setDragging(false) },
        onDrop: e => {
          setDragging(false)
          if (!draggingFiles(e) && !e.dataTransfer.files.length) return
          e.preventDefault()
          void addFiles(Array.from(e.dataTransfer.files))
        },
      }
      const routeName = channel === 'cloud' ? '本地网关' : 'NPC'
      const activeModel = channel === 'cloud' ? cloudModel : space?.model
      const online = !!space?.octopUrl
      const viewing = page?.kind === 'browser'
      const surface = !!space?.configured && (page?.kind === 'desktop' || (online && viewing))
      const nav = { back, close: () => open(null) }
      const expand = () => open('自定义', { kind: 'browser', title: '云浏览器' })
      const desktop = () => open('自定义', { kind: 'desktop', title: '远程桌面' })
      const followImage = () => {
        if (followReply.current && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight
      }
      const state = space?.operation || (ready ? (space.octop ? 'Octop 在线' : 'NPC 在线')
        : live && space.octop ? 'Octop 启动中' : stateLabel[space?.status] || '未配置')
      const workspace = () => open('自定义', { kind: 'settings' })
      const showPanel = panel || (!space?.configured ? '自定义' : null)
      const vpnOnly = page?.kind === 'vpn' && !!space?.configured
      const proxyButton = () => dotLine('link', 'OpenRung 代理',
        (space.vpn ? '已配置 · ' + vpnName(space.vpnCountry) : '未启用') + (space.sn && space.pendingSn === space.sn ? ' · 待重启' : ''),
        () => open('自定义', { kind: 'vpn', title: 'OpenRung 代理' }))
      const showSettings = vpnOnly || page?.kind === 'settings' || !space?.configured
      const drawer = showPanel === '自定义' && page && space?.configured ? page.kind : undefined
      const activityList = () => h(React.Fragment, null,
        !activities.length ? h('p', { className: 'dcnb-muted' }, '暂无活动，发送一条消息即可开始。') : null,
        [['进行中', ['queued', 'running']], ['已完成', ['succeeded']], ['未完成', ['failed', 'canceled']]].map(([title, states]) => {
          const group = activities.filter(({ turn }) => states.includes(turn.status))
          return group.length ? h(React.Fragment, { key: title }, dotSection(title),
            group.map(({ turn }) => h('button', { className: 'dcnb-dot-activity', key: turn.taskId, onClick: () => openActivity(turn) },
              dotTick(turn.status), h('div', null, h('strong', null, turn.text), h('small', null, dotSummary(turn)))))) : null
        }))
      const restart = () => {
        if (locked || !live || !space?.enabled || space.restartPending) return
        if (!window.confirm('重启将先停止当前云环境，再按原配置启动同一仓库。未提交文件及环境内临时数据可能丢失，并消耗新的开发核时。请确认已备份且没有运行中的任务。继续重启？')) return
        void action('restart', { sn: space.sn, confirm: true })
        open('运行')
      }
      const restartLine = () => live && space?.enabled && !space.restartPending
        ? dotLine('run', '重启该环境', '停止后重新启动', restart, locked) : null
      const runtime = () => h(React.Fragment, null,
        dotSection('运行方式'),
        [['cloud', '本地网关', '使用云环境自带的 CNB 模型网关'], ['npc', 'NPC', '通过 WorkBuddyCode 构建运行，使用组织额度']].map(([id, name, detail]) =>
          h('label', { key: id, className: 'dcnb-dot-route' },
            h('input', { type: 'radio', name: 'dot-engine', value: id, checked: channel === id, disabled: locked || (id === 'cloud' && !space.octop),
              onChange: () => void action('runtime', { channel: id, cloudModel }) }),
            h('span', null, name, h('small', null, detail)))),
        dotSection(routeName + '模型'),
        h('select', { className: 'dcnb-select', 'aria-label': routeName + '模型', value: activeModel, disabled: locked,
          onChange: event => void (channel === 'cloud' ? action('runtime', { channel, cloudModel: event.target.value })
            : action('model', { model: event.target.value })) },
          (channel === 'cloud' ? data.cloudModels : data.models.map(m => m.id)).map(id =>
            h('option', { key: id, value: id }, data.models.find(m => m.id === id)?.label || id))),
        channel === 'cloud' ? h(AssistantGatewayCheck, {
          key: [data.owner, data.org, space.sn, cloudModel].join('/'), data, model: cloudModel, disabled: !online || blocked }) : null,
        dotLine('run', '返回对话', '', () => open(null)),
        dotSection('云环境'),
        h(WorkspaceStatus, { space, pollError }),
        proxyButton(),
        restartLine(),
        dotLine('screen', data.org, '工作区设置', workspace),
        dotLine('clock', cpuValue(space.cpus) + ' 核 · ' + (cpuValue(space.cpus) * 2) + ' GB', space.keepAlive ? '自动保活 ' + space.hours + ' 小时' : '未保活', workspace),
        space.sn ? dotLine('file', '环境日志', '', () => navigate({ kind: 'logs', title: '环境日志' })) : null,
        active ? dotLine('clock', '正在运行', '查看进度', () => openActivity(active.turns.at(-1))) : null)
      const custom = () => h(React.Fragment, null,
        dotLine('settings', '工作区设置', state, workspace),
        proxyButton(),
        dotLine('brain', '长期记忆', space.memoryError ? '读取失败' : space.memory ? '仓库已同步' : '云端仓库', () => navigate({ kind: 'memory', title: '长期记忆' })),
        online ? h(React.Fragment, null,
          dotLine('person', '个人资料', 'USER.md', () => navigate({ kind: 'guide', title: '个人资料', path: 'USER.md' })),
          dotLine('file', '助理说明', 'AGENTS.md', () => navigate({ kind: 'guide', title: '助理说明', path: 'AGENTS.md' })),
          dotLine('file', 'Octop 记忆文件', 'MEMORY.md', () => navigate({ kind: 'guide', title: 'Octop 记忆文件', path: 'MEMORY.md' })),
          dotLine('clock', '主动任务', 'PROACTIVE.md', () => navigate({ kind: 'guide', title: '主动任务', path: 'PROACTIVE.md' })),
          dotLine('box', '技能管理', '', () => navigate({ kind: 'skills', title: '技能管理' })),
          dotLine('team', '子助理', '', () => navigate({ kind: 'subagents', title: '子助理' })),
          dotSection('Octop'),
          [['person', '专家与角色', 'experts'], ['link', '连接器', 'connectors'], ['file', '知识库', 'knowledge'],
            ['clock', '定时任务', 'cron'], ['box', '插件管理', 'plugins'], ['settings', '模型管理', 'providers'],
            ['chart', '用量统计', 'usage'], ['browser', '云浏览器', 'browser'], ['screen', '远程桌面', 'desktop'], ['key', '管理账号与登录', 'account']]
            .map(([icon, title, kind]) => dotLine(icon, title, '', () => navigate({ kind, title })))) :
          space.octopRetrySince != null ? h(WorkspaceStatus, { space, pollError }) :
          h('p', { className: 'dcnb-muted' }, space.octopIssue || 'Octop 在线后可以管理技能、记忆和助理说明。'))
      const settingsView = () => h(React.Fragment, null,
        space?.operation ? h(WorkspaceStatus, { space, pollError }) : null,
        vpnOnly ? null : h('select', { className: 'dcnb-select', 'aria-label': '工作区组织', value: data.org ?? '', disabled: busy,
          onChange: event => void action('state', { org: event.target.value }) },
          h('option', { value: '', disabled: true }, '请选择组织'),
          organizations.map(org => h('option', { key: org, value: org }, org))),
        h(AssistantSettings, { key: data.org + '/' + page?.kind, vpnOnly, data, busy: locked, submit: values => action('configure', values), close: () => open(null) }),
        space?.created ? h('p', { className: 'dcnb-muted' }, syncLabel[space.sync] || '') : null,
        restartLine(),
        space?.enabled || live ? dotLine('close', '停止工作区', '', () => void action('stop'), locked || !!space.restartPending) : null)
      const panelContents = () => {
        if (showSettings) return settingsView()
        if (page?.kind === 'memory') return h(AssistantMemory, {
          key: [data.owner, data.org, page.source].join('/'), space, excerpt: page.excerpt,
          busy: blocked, active: !!active, save: values => action('memory', values), reload: () => action('memoryRead'),
        })
        if (viewing) return online ? h(CloudBrowser, { key: [data.owner, data.org, space.sn].join('/'), data, desktop, nav })
          : dotLine('screen', '请先启动 Octop', '工作区设置', workspace)
        if (page && !['guide','read','tree','skills','subagents','activity'].includes(page.kind)) {
          return h(AssistantTools, { key: [data.org, space.sn, page.kind, page.item, page.role].join('/'), page, data, navigate, back, nav,
            runtime: () => open('运行'), insert: text => { setDraft(last => (last + '\n' + text).trim().slice(0, 6000)); open(null); compose.current?.focus() } })
        }
        if (activity) return h(DotActivity, { item: activity, blocked,
          remember: () => navigate({ kind: 'memory', title: '长期记忆', source: activity.turn.taskId,
            excerpt: ['我：' + activity.turn.text, activity.turn.reply && '助理：' + activity.turn.reply].filter(Boolean).join('\n') }),
          logs: () => navigate({ kind: 'logs', title: '执行日志', item: activity.turn.taskId }),
          openThread: () => selectThread(activity.thread.id, activity.turn.taskId),
          cancel: () => action('cancel', { taskId: activity.turn.taskId }) })
        if (page || panel === '文件') {
          if (!online) return dotLine('screen', '请先启动 Octop', '工作区设置', workspace)
          return h(DotWorkspace, { key: [space.repo, space.sn, page?.kind, page?.path, panel].join('/'),
            data, page: page || { kind: 'tree' }, navigate, back,
            attach: path => {
              if (busy || uploading) return
              if (files.length >= 6) { setError('每条消息最多附加 6 个文件'); return }
              setFiles(last => last.some(f => f.path === path) ? last : [...last, { path }])
              compose.current?.focus()
            } })
        }
        if (panel === '历史') return history()
        if (panel === '活动') return activityList()
        if (panel === '运行') return runtime()
        return custom()
      }
      const statusMessage = error || space?.error || pollError || space?.memoryError || space?.note || (live && space.heartbeatError)
      const notice = statusMessage ? h(Banner, { tone: error || space?.error ? 'error' : 'warn' }, String(statusMessage),
        space?.configLog && space.configured && page?.kind !== 'logs' ? dotLine('file', '配置日志', '', () => open('运行', { kind: 'logs', title: '配置日志', item: 'config' })) : null)
        : space?.pendingSn && space.sn === space.pendingSn && live ? h(Banner, { tone: 'warn' }, '设置已保存，重启工作区后生效。') : null
      const persistWidth = width => {
        if (typeof updateUi === 'function') updateUi('assistant', { panelWidth: width > 0 ? width : 0 })
      }
      const panelStyle = panelWidth ? { '--dcnb-panel-width': panelWidth + 'px' } : undefined
      return h('section', {
        className: 'dcnb-assist',
        style: panelStyle,
        ref: assistantRef,
        onKeyDown: e => { if (e.key === 'Escape' && !document.fullscreenElement) page ? back() : open(null) },
      },
        h('div', { className: 'dcnb-assist-main', ...dropProps },
          dragging ? h('div', { className: 'dcnb-don-drop' }, h(DotIcon, { name: 'upload' }), '松开以上传文件或图片') : null,
          h('div', { className: 'dcnb-dot-toolbar' },
            space?.configured ? dotButton('history', '对话历史记录', () => open(panel === '历史' ? null : '历史'),
              { className: 'dcnb-dot-icon dcnb-history-trigger', 'aria-expanded': panel === '历史' }) : null,
            dotButton('run', '运行方式', () => open('运行')),
            !showPanel ? dotButton('panel', '活动与设置', () => open('活动')) : null),
          h('div', { className: 'dcnb-dot-person' }, h(DonAvatar),
            h('button', { type: 'button', className: 'dcnb-dot-pill', title: identity.name, 'aria-expanded': !!showPanel,
              onClick: () => open('活动') }, h('span', null, identity.name))),
          h('div', { className: 'dcnb-assist-scroll', ref: scroller,
            onScroll: ({ currentTarget: el }) => { followReply.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60 } },
            h('div', { className: 'dcnb-dot-conversation' },
              [...(thread?.turns || []), ...(posting ? [posting] : [])].map(turn => {
                const pending = ['running', 'queued'].includes(turn.status)
                const images = replyImages(turn, space)
                const reply = images.length ? (turn.reply || '').split('\n').filter(line => {
                  const path = line.trim().replace(/^\x60|\x60$/g, '').replace(/^!\[[^\]]*\]\(([^)]+)\)$/, '$1')
                  return !images.includes(path)
                }).join('\n').trim() : turn.reply
                const sent = lastSent.current?.id === turn.taskId
                const key = sentKeys.current.get(turn.taskId) || turn.taskId
                return h(React.Fragment, { key },
                  h('div', { className: 'dcnb-dot-bubble dcnb-dot-question', id: 'dot-turn-' + turn.taskId, 'data-new': sent },
                    turnFiles(turn).map(path => h(DonAttachment, { key: path, path, data,
                      source: posting === turn ? files.find(f => f.path === path)?.source : undefined,
                      onClick: () => open('文件', { kind: 'read', path, title: attachmentName(path) }) })),
                    turn.attachmentOnly ? null : turn.text),
                  online && turn.browser && turn.sn === space.sn ? pending && !viewing
                    ? h(CloudBrowser, { key: 'browser', data, expand, desktop })
                    : h('button', { type: 'button', className: 'dcnb-cloud-link', onClick: expand },
                      h(DotIcon, { name: 'browser' }), '打开云浏览器') : null,
                  reply ? h('div', { key: 'reply', className: 'dcnb-dot-bubble dcnb-dot-answer', 'data-new': sent || pending },
                    renderNpcMarkdown(reply)) : null,
                  images.map(path => h(DonAttachment, { key: path, path, data, output: true, loaded: followImage })),
                  turn.imageError && !images.length ? h('div', { className: 'dcnb-dot-bubble' }, '图片未能保存，请在输出文件中检查。') : null,
                  pending && !turn.reply ? h('div', { key: 'loading', className: 'dcnb-dot-bubble dcnb-dot-typing',
                    'data-new': sent, role: 'status', 'aria-label': identity.name + ' 正在回复' }, h('i'), h('i'), h('i')) : null,
                  !pending && ((!turn.reply && !images.length) || turn.error) ? h('div', { className: 'dcnb-dot-bubble' }, turn.error || dotStates[turn.status]) : null)
              }),
              !showPanel ? notice : null)),
          space?.configured ? h('div', { className: 'dcnb-dot-compose' },
            !posting && files.length ? h('div', { className: 'dcnb-don-tray' },
              files.map(f => h(DonAttachment, { key: f.path, ...f, data, remove: true,
                onClick: () => setFiles(last => last.filter(item => item.path !== f.path)) }))) : null,
            uploading ? h('div', { className: 'dcnb-dot-compose-note', role: 'status', style: { overflowWrap: 'anywhere' } }, '上传中 · ' + uploading) : null,
            currentActive && thread.turns.at(-1)?.channel === 'cloud' ? h('div', { className: 'dcnb-dot-compose-note' },
              h('button', { type: 'button', disabled: blocked, onClick: () => action('cancel', { taskId: thread.turns.at(-1).taskId }) }, '停止本轮')) : null,
            otherActive ? h('div', { className: 'dcnb-dot-compose-note' },
              h('button', { onClick: () => selectThread(otherActive.id) },
                '另一段对话正在运行 · 查看进度')) : null,
            h('input', { type: 'file', multiple: true, hidden: true, ref: picker, onChange: e => {
              const list = Array.from(e.target.files)
              e.target.value = ''
              void addFiles(list)
            } }),
            h('div', { className: 'dcnb-dot-input' },
              dotButton('plus', '上传文件和图片', () => online ? picker.current?.click() : workspace(), { disabled: busy || !!uploading }),
              h('textarea', { ref: compose, rows: 1, maxLength: 6000, placeholder: '发送消息', value: posting ? '' : draft,
                disabled: busy, 'aria-label': '发送消息', onChange: e => setDraft(e.target.value),
                onKeyDown: e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send() } } }),
              ready || directNpc ? dotButton('send', directNpc ? '使用独立 NPC 发送' : '发送', send, { className: 'dcnb-dot-icon dcnb-dot-send', disabled: sendLocked || (!draft.trim() && !files.length) })
                : dotButton('settings', '配置工作区', workspace))) : null),
        showPanel ? h(PanelResizer, {
          width: panelWidth || 425,
          onChange: width => setPanelWidth(width),
          onCommit: persistWidth,
        }) : null,
        showPanel ? h('aside', { className: 'dcnb-dot-panel', 'data-octop': drawer, 'data-remote': !!surface, 'aria-label': panel === '历史' ? '对话历史记录' : identity.name + ' 详情' },
          surface ? null : h('div', { className: 'dcnb-dot-panel-header' },
            page && space?.configured ? dotButton('back', '返回', back) : null,
            panel === '历史' ? h('strong', { className: 'dcnb-history-title' }, '对话历史记录') : null,
            drawer ? h('div', { className: 'dcnb-ot-breadcrumb' }, '自定义', h('span', null, '/'),
              h('strong', null, page.title || '工作区设置')) : null,
            h('span', { className: 'dcnb-spacer' }),
            activity ? dotButton('more', '查看对话', () => selectThread(activity.thread.id, activity.turn.taskId)) : null,
            space?.configured ? dotButton(panel === '历史' ? 'close' : 'panel', panel === '历史' ? '关闭历史记录' : '关闭详情', () => open(null), { 'aria-expanded': true }) : null),
          panel !== '历史' && (!page || !space?.configured) ? h('div', { className: 'dcnb-dot-person' }, h(DonAvatar), h(AssistantName, identity)) : null,
          panel !== '历史' && !page && space?.configured ? h(React.Fragment, null,
            h('div', { className: 'dcnb-dot-tabs', role: 'tablist' },
              ['活动', '文件', '运行', '自定义'].map(tab => h('button', { key: tab, className: 'dcnb-dot-tab', role: 'tab',
                'aria-selected': showPanel === tab, onClick: () => open(tab) }, tab)))) : null,
          h('div', { className: 'dcnb-dot-content', ref: panelBody }, notice, panelContents())) : null)
    }

    const vpnNames = new Intl.DisplayNames(['zh-CN'], { type: 'region', fallback: 'none' })
    const vpnEnglish = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' })
    const vpnName = code => !code || code === 'AUTO' ? '自动选择'
      : /^[A-Z]{2}$/.test(code) ? vpnNames.of(code) || code : code

    let vpnIcons
    function useVpnFlags() {
      return useApiState(() => vpnIcons ??= callApi('vpn.flags', {}).catch(error => {
        vpnIcons = null
        throw error
      }), []).data
    }

    function VpnFlag({ code, flags }) {
      if (code && flags?.[code]) return h('img', { alt: '', className: 'dcnb-flag', width: 24, height: 16,
        src: 'data:image/webp;base64,' + flags[code] })
      return h('svg', { width: 24, height: 19, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, 'aria-hidden': true },
        h('circle', { cx: 12, cy: 12, r: 10 }), h('ellipse', { cx: 12, cy: 12, rx: 4, ry: 10 }), h('path', { d: 'M2 12h20' }))
    }

    function VpnCountries({ flags, value, choose, close }) {
      const [search, setSearch] = useState('')
      const sample = useApiState(() => callApi('vpn.countries', {}), [])
      const counts = sample.data ?? {}
      const term = search.trim().toLowerCase()
      const codes = useMemo(() => {
        const list = flags ? Object.keys(flags) : Array.from({ length: 676 }, (_, i) =>
          String.fromCharCode(65 + Math.floor(i / 26), 65 + i % 26)).filter(code => vpnNames.of(code))
        return list.filter(code => !['EU', 'UN', 'ZZ', 'XX'].includes(code))
          .sort((a, b) => vpnName(a).localeCompare(vpnName(b), 'zh-CN'))
      }, [flags])
      const matches = codes.filter(code => !term || [code, vpnName(code), vpnEnglish.of(code)].some(s => s?.toLowerCase().includes(term)))
      const found = matches.filter(code => counts[code]).sort((a, b) => counts[b] - counts[a])
      const others = matches.filter(code => !counts[code])
      const option = code => h('button', { key: code, type: 'button', className: 'dcnb-country-option',
        'aria-pressed': value === code, onClick: () => choose(code) },
        h(VpnFlag, { code, flags }), h('span', null, vpnName(code)),
        h('small', { className: 'dcnb-muted' }, code || '由 OpenRung 选线'),
        h('span', { className: 'dcnb-spacer' }),
        counts[code] ? h('small', { className: 'dcnb-muted' }, counts[code] + ' 个中继') : null,
        value === code ? h('span', { 'aria-hidden': true }, '✓') : null)
      return h(React.Fragment, null,
        h('div', { className: 'dcnb-row' }, h('strong', null, '选择中继国家或地区'), h('span', { className: 'dcnb-spacer' }),
          h('button', { type: 'button', className: 'dcnb-btn', onClick: close }, '关闭')),
        h('input', { type: 'search', className: 'dcnb-input', autoFocus: true, value: search,
          placeholder: '搜索国家、地区或代码', 'aria-label': '搜索国家、地区或代码',
          onKeyDown: e => { if (e.key === 'Enter') e.preventDefault() }, onChange: e => setSearch(e.target.value) }),
        option(''),
        h('div', { className: 'dcnb-country-list', key: term },
          found.length ? h('div', { className: 'dcnb-country-caption' }, '本次目录中的地区') : null,
          found.map(option),
          others.length ? h('div', { className: 'dcnb-country-caption' },
            sample.error || (sample.status === 'loading' ? '正在读取中继目录…' : found.length ? '其他地区' : '全部地区'),
            ' · 需有可用中继') : null,
          others.map(option),
          !matches.length ? h('div', { className: 'dcnb-country-caption' }, '未找到匹配的地区') : null),
        h('small', { className: 'dcnb-muted' }, '目录只展示部分中继，具体可用性以连接结果为准。'))
    }

    function VpnCountryPicker({ value, onChange, disabled }) {
      const flags = useVpnFlags()
      const dialog = useRef(null)
      const [open, setOpen] = useState(false)
      const close = () => dialog.current.close()
      return h(React.Fragment, null,
        h('button', { className: 'dcnb-country-trigger', type: 'button', disabled, 'aria-haspopup': 'dialog',
          'aria-label': '中继地区 · ' + vpnName(value), onClick: () => { dialog.current.showModal(); setOpen(true) } },
          h(VpnFlag, { code: value, flags }), vpnName(value),
          h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', 'aria-hidden': true },
            h('path', { d: 'm4 6 4 4 4-4', stroke: 'currentColor', strokeWidth: 1.5, fill: 'none' }))),
        h('dialog', { className: 'dcnb-country-dialog', ref: dialog, 'aria-label': '选择中继国家或地区', onClose: () => setOpen(false) },
          open ? h(VpnCountries, { flags, value, choose: code => { onChange(code); close() }, close }) : null))
    }

    function VpnExit({ connectionId, country, connected }) {
      const flags = useVpnFlags()
      const [exit, setExit] = useState(null)
      const started = useRef(false)
      const refresh = useCallback(async () => {
        setExit(null)
        try {
          const result = await callApi('vpn.exitIp', {})
          if (result.connectionId !== connectionId) throw new Error('中继已切换，正在等待最新连接状态。')
          setExit({ ...result, at: new Date().toLocaleTimeString() })
        } catch (err) { setExit({ error: err.message }) }
      }, [connectionId])
      useEffect(() => {
        if (!connected || started.current) return
        started.current = true
        refresh()
      }, [connected, refresh])
      if (!started.current && !connected) return null
      return h('div', { className: 'dcnb-vpn-exit' },
        h('div', { className: 'dcnb-row', role: 'status' },
          h('span', { className: 'dcnb-muted' }, '实际出口'),
          exit?.ip ? h(React.Fragment, null,
            h(VpnFlag, { code: exit.country, flags }), h('strong', null, exit.country ? vpnName(exit.country) : '地区未知'),
            h('code', null, exit.ip), h(CopyButton, { text: exit.ip })) : exit?.error || '正在查询出口 IP 和地区…',
          h('span', { className: 'dcnb-spacer' }),
          exit?.at ? h('small', { className: 'dcnb-muted' }, exit.at) : null,
          h('button', { className: 'dcnb-btn', type: 'button', onClick: refresh, disabled: !connected || !exit }, '刷新出口')),
        h('div', { className: 'dcnb-vpn-tip' }, country && exit?.country && country !== exit.country
          ? '所选中继位于' + vpnName(country) + '，出口 IP 定位与所选地区不同。'
          : '经代理自动查询 Cloudflare，失败时由 ipify 仅查询 IP。'))
    }

    function VpnTab() {
      const host = useApiState(() => callApi('vpn.status', {}), [])
      const repos = useApiState(() => callApi('vpn.repos', {}), [])
      const [selection, setCountry] = useState(null)
      const country = selection ?? host.data?.country ?? ''
      useEffect(() => {
        if (host.data) setCountry(prev => prev ?? host.data.country ?? '')
      }, [host.data])
      const [device, setDevice] = useState('windows')
      const [query, setQuery] = useState('')
      const [selected, setSelected] = useState([])
      const [branches, setBranches] = useState({})
      const [results, setResults] = useState({})
      const [busy, setBusy] = useState(false)
      const [acting, setActing] = useState(false)
      const [error, setError] = useState('')
      const [confirm, setConfirm] = useState('')
      const commands = useApiState(() => callApi('vpn.commands', { country }), [country])
      const state = host.data?.state
      const isWindows = host.data?.target === 'windows-amd64'
      const systemPending = isWindows && host.data?.httpsVerified && host.data?.systemProxy !== 'active'
      const labels = { verifying: isWindows ? '正在检查系统代理与 HTTPS' : '正在验证 HTTPS', unverified: systemPending ? '系统代理未生效' : '出网未通过',
        installing: '正在准备 OpenRung', connecting: '正在连接', connected: isWindows ? '系统代理已启用' : '已连接',
        disconnecting: '正在断开', disconnected: '未连接', failed: '连接失败' }
      const active = ['installing', 'connecting', 'connected', 'disconnecting', 'verifying', 'unverified'].includes(state)
      const rows = repos.data?.rows ?? []
      const filtered = rows.filter(row => row.slug.toLowerCase().includes(query.trim().toLowerCase()))
      const all = filtered.length > 0 && filtered.every(row => selected.includes(row.slug))
      const chosen = rows.filter(row => selected.includes(row.slug))
      const eligible = chosen.filter(row => results[row.slug]?.revision && (confirm === 'test' || results[row.slug].enabled === (confirm === 'remove')))
      const update = (slug, value) => setResults(prev => ({ ...prev, [slug]: value }))
      useEffect(() => {
        if (!active) return
        const timer = setInterval(host.reload, state === 'connected' ? 5000 : 1600)
        return () => clearInterval(timer)
      }, [active, state, host.reload])

      function downloadCommand(text) {
        const shell = device !== 'windows'
        const url = URL.createObjectURL(new Blob([shell ? '#!/bin/bash\n' + text : '\ufeff' + text.replace(/\n/g, '\r\n')], { type: 'text/plain;charset=utf-8' }))
        const link = document.createElement('a')
        link.href = url
        link.download = 'OpenRung-' + device + (shell ? '.sh' : '.ps1')
        link.click()
        setTimeout(() => URL.revokeObjectURL(url), 1000)
      }
      async function toggleHost(verifyOnly = false, repair = false) {
        setActing(true)
        setError('')
        try {
          await callApi(verifyOnly ? 'vpn.verify' : active ? 'vpn.disconnect' : 'vpn.connect', { country, repair })
        } catch (err) { setError(err.message) }
        finally { host.reload(); setActing(false) }
      }

      async function batch(mode, items) {
        setBusy(true)
        setConfirm('')
        const queue = [...items]
        async function worker() {
          while (queue.length) {
            const row = queue.shift()
            const slug = row.slug
            const prev = results[slug]
            const target = { repo: slug, owner: repos.data.owner, branch: branches[slug]?.trim() || row.defaultBranch || undefined }
            update(slug, { pending: mode === 'check' ? '读取配置中…' : mode === 'test' ? '正在测试出网…' : '正在提交并核对…' })
            try {
              if (mode === 'test') {
                const test = await callApiJob('vpn.trial', { ...target, branch: prev.branch, country, confirm: true })
                update(slug, { ...prev, test: { ...test, region: vpnName(country) } })
                continue
              }
              const data = mode === 'check' ? await callApi('vpn.inspect', target)
                : await callApiJob('vpn.apply', { ...target, branch: prev.branch, revision: prev.revision, repairLine: prev.repairLine,
                  enabled: mode === 'add', country, confirm: true })
              update(slug, data)
            } catch (err) { update(slug, { error: err.message }) }
          }
        }
        try { await Promise.all([worker(), worker(), worker()]) }
        finally { setBusy(false) }
      }

      const action = (text, fn, disabled = false, primary = false) => h('button', {
        className: primary ? 'dcnb-vpn-action' : 'dcnb-btn', type: 'button', disabled, onClick: fn,
      }, text)
      const tip = text => h('div', { className: 'dcnb-muted dcnb-vpn-tip' }, text)
      const choose = next => { setSelected(next); setConfirm('') }
      const region = vpnName(country)
      const snippet = commands.data?.[device]
      const connected = state === 'connected'
      const hostLabel = active ? '断开' : '连接'
      const flags = useVpnFlags()
      const statusLabel = data => data?.pending || data?.error || (data?.enabled
        ? h('span', { className: 'dcnb-vpn-saved' }, '已配置', h(VpnFlag, { flags, code: data.country }), vpnName(data.country))
        : data?.createFile ? '需新建 .cnb.yml' : data?.revision ? '未配置' : '待检查')
      return h('div', { className: 'dcnb-vpn' },
        h('section', { className: 'dcnb-vpn-top', 'data-on': connected },
          h('div', { className: 'dcnb-row' },
            h('svg', { width: 22, height: 24, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, 'aria-hidden': true },
              h('path', { d: 'M12 2 3.5 5.5V11c0 5.5 4 9 8.5 11 4.5-2 8.5-5.5 8.5-11V5.5Z M8 12l2.5 2.5L16 9' })),
            h('strong', null, 'OpenRung'), h('span', { className: 'dcnb-muted' }, host.data?.version ? 'v' + host.data.version : '首次连接自动下载'),
            h('span', { className: 'dcnb-spacer' }),
            h('div', { className: 'dcnb-row' }, '中继地区', h(VpnCountryPicker, {
              value: country, disabled: busy || acting, onChange: code => { setCountry(code); setConfirm('') } }))),
          active && country !== host.data.country ? tip('主机当前为' + vpnName(host.data.country) + '，断开并重新连接后使用' + region + '。') : null,
          h('div', { className: 'dcnb-vpn-main' },
            h('button', { type: 'button', className: 'dcnb-vpn-power', onClick: () => toggleHost(), 'aria-label': hostLabel + ' DSH 主机',
              disabled: acting || !host.data?.supported || state === 'disconnecting' },
              h('svg', { width: 30, height: 30, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeLinecap: 'round', strokeWidth: 1.8 },
                h('path', { d: 'M12 2v9M6 5.8a9 9 0 1 0 12 0' }))),
            h('div', null, tip('DSH 主机 · ' + (host.data?.target ?? '检测中') + (host.data?.upstream ? ' · 已启用上游代理' : '')),
              h('div', { className: 'dcnb-vpn-state', role: 'status' }, (['installing', 'verifying'].includes(state) && host.data?.step) || labels[state] || (host.error ? '状态未知' : '读取中')),
              tip(connected ? [vpnName(host.data.country), host.data.relay, 'HTTPS 已验证'].filter(Boolean).join(' · ')
                : systemPending ? '仅本地代理可用' : '点击电源' + hostLabel + '主机代理')),
            h('span', { className: 'dcnb-spacer' }),
            h('div', null, tip('仅本机可访问'), h('div', { className: 'dcnb-row' },
              h('code', null, '127.0.0.1:17890'), h(CopyButton, { text: 'http://127.0.0.1:17890' })))),
          isWindows ? tip('电源键控制这台 Windows 主机的系统代理。断开时恢复原设置，只有遵循系统代理的应用会使用中继。')
            : tip(host.data?.target?.startsWith('linux') ? 'Linux 应用需指定上方代理地址。' : '连接时切换系统代理，断开时恢复。'),
          (connected || state === 'unverified') ? h('div', { className: 'dcnb-row dcnb-vpn-tools' },
            tip('上次检测 · ' + new Date(host.data.checkedAt).toLocaleTimeString()),
            action('重新检测', () => toggleHost(true), acting),
            systemPending ? action('修复系统代理', () => toggleHost(true, true), acting, true) : null) : null,
          (connected || state === 'verifying') && host.data.connectionId ? h(VpnExit, {
            key: host.data.connectionId, connectionId: host.data.connectionId, country: host.data.country, connected }) : null,
          host.data && !host.data.supported ? h(Banner, null, '此平台没有官方客户端') : null,
          error || host.data?.error || host.error ? h(Banner, null, error || host.data?.error || host.error) : null),
        h('details', { className: 'dcnb-card dcnb-vpn-device' },
          h('summary', null, '其他电脑与临时连接'),
          tip('本机运行 DSH 时，直接使用上方电源键即可。其他设备上的独立脚本会单独下载客户端。'),
          h('div', { className: 'dcnb-row' },
            h('select', { className: 'dcnb-select', value: device, 'aria-label': '目标设备', onChange: e => setDevice(e.target.value) },
              Object.entries({ windows: 'Windows · PowerShell', mac: 'macOS · 终端', linux: 'Linux · 终端',
                start: '云环境 · 临时连接', stop: '云环境 · 断开临时连接' }).map(([id, label]) => h('option', { key: id, value: id }, label))),
            snippet && commands.status === 'ready' ? h(CopyButton, { key: device + country, text: snippet }) : null,
            snippet && commands.status === 'ready' && ['windows','mac','linux'].includes(device)
              ? action('下载启动脚本', () => downloadCommand(snippet), false, true) : null),
          device === 'start' || device === 'stop' ? tip('在云环境的独立 Bash 终端执行，仅当前终端及其子进程使用。断开后关闭该终端。')
            : tip((device === 'linux' ? 'Linux 应用需指定代理 127.0.0.1:17890。' : '连接时会切换系统代理。') + '看到 HTTPS verified 表示出网成功，按 Ctrl+C 断开。'),
          commands.error ? h(Banner, null, commands.error) : h('details', null, h('summary', null, '查看命令'),
            h('pre', { className: 'dcnb-mono' }, commands.status === 'ready' ? snippet : '准备中…'))),
        h('section', { className: 'dcnb-card' },
          h('div', { className: 'dcnb-row' }, h('strong', null, '仓库云环境'), tip('已选 ' + chosen.length + ' / ' + rows.length),
            h('span', { className: 'dcnb-spacer' }),
            action('刷新', () => { choose([]); setResults({}); repos.reload() }, busy)),
          tip('中继地区 · ' + region + '。先检查配置，再确认写入。选中分支的开发环境下次启动时自动连接，现有环境不会被重启。'),
          h('div', { className: 'dcnb-row dcnb-vpn-tools' },
            h('input', { className: 'dcnb-input', placeholder: '搜索组织或仓库', value: query, onChange: e => setQuery(e.target.value) }),
            action(all ? '取消筛选项' : '全选筛选项', () => choose(all ? selected.filter(s => !filtered.some(row => row.slug === s)) :
              [...new Set([...selected, ...filtered.map(row => row.slug)])]), busy || !filtered.length),
            action('清空', () => choose([]), busy || !chosen.length)),
          repos.error ? h(Banner, null, repos.error) : null,
          h('div', { className: 'dcnb-vpn-list' },
            !filtered.length && !repos.error ? tip(repos.status === 'loading' ? '正在读取仓库…' : '没有匹配的仓库') : null,
            filtered.map(row => {
              const slug = row.slug
              const data = results[slug]
              const running = row.environments.filter(item => String(item.status).startsWith('running'))
              return h('div', { key: slug, className: 'dcnb-vpn-repo', 'data-selected': selected.includes(slug) },
                h('label', null, h('input', { type: 'checkbox', checked: selected.includes(slug), disabled: busy, onChange: e =>
                  choose(e.target.checked ? [...selected, slug] : selected.filter(s => s !== slug)) }),
                  h('span', null, slug, running.length ? tip('运行中 · ' + running.map(item => item.branch).join('、')) : null)),
                h('input', { className: 'dcnb-input', 'aria-label': slug + ' 分支', value: branches[slug] ?? '',
                  placeholder: data?.branch || row.defaultBranch || '默认分支', disabled: busy,
                  onChange: e => { setBranches({ ...branches, [slug]: e.target.value }); update(slug, null); setConfirm('') } }),
                h('span', { className: 'dcnb-vpn-result', 'data-error': !!data?.error, 'data-ready': !!data?.enabled }, statusLabel(data),
                  data?.repairLine ? tip('需调整 YAML 第 ' + data.repairLine + ' 行') : null,
                  data?.test ? h('div', { className: 'dcnb-vpn-result', 'data-error': !data.test.ok, 'data-ready': data.test.ok },
                    data.test.region + ' · ' + data.test.reason, tip(data.test.sn)) : null))
            })),
          h('div', { className: 'dcnb-row dcnb-vpn-tools' },
            action(busy ? '处理中…' : '检查配置', () => batch('check', chosen), busy || !chosen.length, true),
            action('云端联网测试', () => setConfirm('test'), busy || !chosen.some(r => results[r.slug]?.revision)),
            action('启用代理', () => setConfirm('add'), busy || !chosen.some(r => results[r.slug]?.enabled === false)),
            action('移除配置', () => setConfirm('remove'), busy || !chosen.some(r => results[r.slug]?.enabled))),
          confirm ? h('div', { className: 'dcnb-vpn-confirm' },
            h('strong', null, confirm === 'test' ? '云端联网测试 · ' + region : confirm === 'add' ? '启用 OpenRung · ' + region : '移除 OpenRung'),
            tip(confirm === 'test' ? '每个仓库将消耗一次临时构建的额度，分别验证 HTTP 和 SOCKS5 出网。不提交文件，不重启现有环境。' : '仅处理下列已检查且适用的分支。每个仓库将运行一次 CNB 构建并提交 .cnb.yml，消耗所属组织额度。'),
            h('p', null, eligible.map(r => r.slug + ' @ ' + results[r.slug].branch + (confirm === 'test' ? '' : results[r.slug].createFile ? '（新建文件）' : results[r.slug].repairLine ? '（第 ' + results[r.slug].repairLine + ' 行改为 YAML 块格式，保留 echo 命令）' : '')).join('、')),
            confirm === 'add' ? tip('代理将用于开发环境中读取代理变量的程序。连接失败可能中断后续启动步骤。') : null,
            h('div', { className: 'dcnb-row' },
              action((confirm === 'test' ? '确认测试 ' : '确认提交 ') + eligible.length + ' 个仓库', () => batch(confirm, eligible), !eligible.length, true),
              action('取消', () => setConfirm('')))) : null,
          tip('“已配置”表示仓库内容已核对。临时构建只验证当次出网，实际环境以启动日志为准。代理使用社区中继，请优先使用 HTTPS。')))
    }

    const TABS = [
      ['account', '账号'],
      ['repos', '仓库'],
      ['envs', '开发环境'],
      ['market', '模板市场'],
      ['usage', '用量'],
      ['npc', 'NPC'],
      ['assistant', '助理'],
      ['cloud', '模型接入'],
      ['keepalive', '保活'],
      ['vpn', 'VPN'],
    ]

    function Panel() {
      const [ui, updateUi] = useUiState()
      const tab = TABS.some(([id]) => id === ui.tab) ? ui.tab : 'account'
      const setTab = useCallback((id) => updateUi('tab', id), [updateUi])
      const status = useApiState(() => callApi('status'), [])
      /**
       * 切换账号后重挂载当前页签的依据。
       *
       * 账号切换现在只发生在「账号」页，但重建规则仍然必要：在账号页切完之后
       * 回到仓库页，那一页的 `useApiState` 还是旧账号拉的数据 —— 不清掉就会看到
       * 别人的仓库。所以按「当前账号身份」重建页签，而不是依赖各页自己去发现。
       */
      const accountKey = status.data?.account?.accountId ?? status.data?.user?.username ?? 'anonymous'
      const current = TABS.find((row) => row[0] === tab) ?? TABS[0]
      useEffect(() => {
        const onExpired = () => {
          try { status.reload() } catch {}
        }
        window.addEventListener(AUTH_EXPIRED_EVENT, onExpired)
        return () => window.removeEventListener(AUTH_EXPIRED_EVENT, onExpired)
      }, [status.reload])

      return h(
        'div',
        { className: 'dcnb-page' },
        h('style', null, CSS),
        h(
          'header',
          { className: 'dcnb-head' },
          h(Glyph, { size: 20 }),
          h(
            'div',
            null,
            h('h1', null, 'CNB'),
            /**
             * 副标题：一句定位描述。
             *
             * 原来是一串功能罗列（「扫码登录、仓库、云原生开发、模板市场…」），
             * 读起来像说明书目录。中间试过在前面挂当前页签名（「账号 · …」），
             * 但那个点加得很突兀 —— 页签高亮已经在导航栏上表达了「你在哪」，
             * 标题这里不需要再重复一次。所以只留宣传语。
             */
            h('p', { className: 'dcnb-tagline' },
              'CNB 云原生开发平台一站式控制台 —— 扫码接入账号，管理代码仓库与开发环境，',
              '逛一逛 1500+ 模板市场，随时掌握组织用量，把云端 AI 模型一键写进本机配置。',
            ),
          ),
          h('span', { className: 'dcnb-spacer' }),
          status.status === 'error'
            ? h('span', { className: 'dcnb-muted' }, status.error)
            : h(
                'span',
                { className: 'dcnb-muted' },
                status.data?.loggedIn
                  ? `已登录：${status.data?.user?.nickname ?? status.data?.user?.username ?? 'CNB'}`
                  : '未登录',
              ),
        ),
        h(
          'nav',
          { className: 'dcnb-tabs', role: 'tablist' },
          TABS.map(([id, label]) =>
            h(
              'button',
              {
                key: id,
                className: 'dcnb-tab',
                role: 'tab',
                'data-active': id === tab,
                'aria-selected': id === tab,
                onClick: () => setTab(id),
              },
              label,
            ),
          ),
        ),
        h(
          'div',
          { className: 'dcnb-body' },
          h(
            React.Fragment,
            { key: `${tab}-${accountKey}` },
            tab === 'account'
              ? h(AccountTab, { status: status.data, onRefresh: status.reload })
              : null,
            tab === 'repos' ? h(ReposTab, { status: status.data, ui, updateUi }) : null,
            tab === 'envs' ? h(EnvironmentsTab, { status: status.data, ui, updateUi }) : null,
            tab === 'market' ? h(MarketTab, { status: status.data, ui, updateUi }) : null,
            tab === 'usage' ? h(UsageTab, { status: status.data }) : null,
            tab === 'cloud' ? h(CloudGatewayTab, { status: status.data }) : null,
            tab === 'npc' ? h(NpcTab, { status: status.data, ui, updateUi }) : null,
            tab === 'assistant' ? h(AssistantTab, { key: status.data?.account?.accountId ?? status.data?.user?.username, status: status.data }) : null,
            tab === 'vpn' ? h(VpnTab) : null,
            tab === 'keepalive' ? h(KeepaliveTab, { status: status.data }) : null,
          ),
        ),
      )
    }

    /**
     * 侧边栏图标：CNB 官方 logo。
     *
     * 原来是自绘的「方框 + A/M 笔画」，用户看到的是「方框 + AI」那种样子。
     * 这里换成 cnb.cool 的 favicon.svg 图形（就是那个像橘子的圆形标），
     * 但用 `currentColor` 而不是写死颜色 —— 侧边栏的文字色会随主题变化
     * 写死白色的话浅色主题下会看不见。
     *
     * 坐标沿用官方 viewBox 的 0 0 320 320，所以这里把 viewBox 改成 320。
     */

    function Glyph({ size = 16 } = {}) {
      return h(
        'svg',
        { width: size, height: size, viewBox: '0 0 320 320', fill: 'none', 'aria-hidden': true },
        h('path', { d: 'M228.906 40.2412C229.882 37.5108 228.906 34.3903 226.759 32.44C219.342 26.004 200.799 12.3519 173.082 10.4016C141.852 8.06121 122.528 16.4475 112.769 22.6885C108.474 25.4189 108.279 31.4649 112.183 34.3903L191.625 96.2149C198.652 101.676 208.997 98.5553 211.729 90.169L228.711 40.2412H228.906Z', fill: 'currentColor' }),
        h('path', { d: 'M32.9381 223.564C29.6199 225.71 28.2536 229.805 29.2295 233.511C32.1573 244.432 41.3312 266.861 66.9009 287.534C92.4706 308.012 122.725 310.353 135.607 309.963C139.511 309.963 142.829 307.427 144 303.722L194.945 142.627C198.653 130.925 185.576 121.173 175.426 127.999L32.9381 223.564Z', fill: 'currentColor' }),
        h('path', { d: 'M70.2169 53.4955C67.6794 52.5203 64.9468 52.7153 62.6045 53.8855C53.2355 58.9563 29.032 74.7538 16.54 107.324C6.78054 132.288 10.0987 159.982 12.8314 173.439C13.6121 177.925 18.2967 180.46 22.5908 178.705L175.424 119.026C186.354 114.735 186.354 99.3276 175.424 95.0369L70.2169 53.4955Z', fill: 'currentColor' }),
        h('path', { d: 'M297.03 168.968C301.519 171.893 307.57 169.358 308.351 164.092C310.303 150.05 312.06 125.866 304.057 107.338C293.321 82.9591 274.974 67.7468 266.19 61.7008C263.458 59.7505 259.749 59.9456 257.212 62.2859L218.564 96.4162C212.318 102.072 212.904 112.019 219.931 116.699L297.03 168.968Z', fill: 'currentColor' }),
        h('path', { d: 'M189.089 299.428C188.699 303.914 192.603 307.814 197.092 307.229C211.731 305.669 241.79 299.818 264.237 278.365C286.098 257.496 293.32 232.728 295.272 222.781C295.858 220.051 295.272 217.32 293.515 215.175L225.98 131.897C218.758 122.925 204.119 127.411 203.143 138.918L189.089 299.233V299.428Z', fill: 'currentColor' }),
      )
    }

    // DSH 0.1 exposes sidebar actions before it supports main panels.
    function LegacyPanelButton({ wide }) {
      const dialog = useRef(null)
      const [open, setOpen] = useState(false)
      return h(React.Fragment, null,
        h('button', {
          type: 'button', title: 'CNB', 'aria-label': 'CNB',
          style: { display: 'flex', alignItems: 'center', gap: 6, padding: 8, cursor: 'pointer', color: 'inherit' },
          onClick: () => { dialog.current.showModal(); setOpen(true) },
        }, h(Glyph), wide ? 'CNB' : null),
        h('dialog', {
          ref: dialog, 'aria-label': 'CNB', onClose: () => setOpen(false),
          style: {
            position: 'fixed', inset: 0, margin: 'auto', padding: 0, border: 0, borderRadius: 12,
            width: 'min(1180px, 96vw)', height: '92dvh',
            background: 'var(--dsw-alias-bg-base, Canvas)', color: 'var(--dsw-alias-label-primary, CanvasText)',
          },
        }, open && h('div', { style: { height: '100%', display: 'flex', flexDirection: 'column' } },
          h('button', {
            type: 'button', style: { alignSelf: 'flex-end', padding: '8px 16px', cursor: 'pointer', color: 'inherit' },
            onClick: () => dialog.current.close(),
          }, '关闭'),
          h('div', { style: { minHeight: 0, flex: 1 } }, h(Panel)),
        )),
      )
    }

    const inject = ['slots', 'layout']

    function apply(ctx) {
      if (typeof ctx.layout.selectPanel === 'function') {
        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register(
            { name: 'sidebar.panellist', id: PANEL_ID, order: 31, label: 'CNB' },
            Glyph,
          ),
        )
        ctx.slots.inject('main', () =>
          ctx.slots.register({ name: 'main', key: PANEL_ID }, Panel),
        )
      } else {
        ctx.slots.inject('sidebar.footer.action', () =>
          ctx.slots.register({ name: 'sidebar.footer.action', id: PANEL_ID, order: 31 }, LegacyPanelButton),
        )
      }
      ctx.slots.inject('conversation.input.right', () =>
        ctx.slots.register({ name: 'conversation.input.right', id: 'dsh-cnb-credits', order: 100, label: 'CNB AI 用量' }, ComposerCredits),
      )
    }

    return { inject, apply, Panel, PANEL_ID, NS }
  },
})
