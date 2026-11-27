import { createApp } from '../companion/server.mjs';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
const root = path.resolve('output/playwright/fixture');
const app = await createApp({ root: path.join(root,'library'), stateDir: path.join(root,'state'), token: 'b'.repeat(64) });
app.server.listen(38477,'127.0.0.1');
http.createServer(async(req,res)=>{
  if(req.url==='/style.css') { res.setHeader('Content-Type','text/css'); return res.end('body{margin:0;background:#f3eee5;color:#243c36;font-family:system-ui}header{position:fixed;top:0;left:0;right:0;height:70px;background:#f3eee5;display:flex;align-items:center;justify-content:space-between;padding:0 45px;z-index:2;border-bottom:1px solid #bec9b7}main{padding:180px 70px 80px}h1{font:normal 100px Georgia,serif;margin:0;max-width:800px}p{font-size:19px;max-width:500px;line-height:1.8}.art{height:400px;background:#315e50;margin:70px 0;color:#e5d68f;font:italic 110px Georgia;display:grid;place-items:center}.section{height:620px;border-top:1px solid #bec9b7;padding:50px 0;font-size:28px}.orb{display:inline-block;width:35px;height:35px;background:#c68359;border-radius:50%;animation:move 3s infinite alternate}@keyframes move{to{transform:translateX(110px)}}button{border:1px solid #315e50;background:transparent;padding:10px 25px;font:16px system-ui;cursor:pointer}button:hover{background:#315e50;color:white}'); }
  if(req.url==='/demo.js') { res.setHeader('Content-Type','text/javascript'); return res.end('document.querySelector("button").onclick=()=>document.querySelector("#menu").hidden=!document.querySelector("#menu").hidden'); }
  if(req.url==='/icon.png') { res.setHeader('Content-Type','image/png'); return res.end(await readFile('extension/icons/128.png')); }
  res.setHeader('Content-Type','text/html;charset=utf-8');res.end('<!doctype html><html lang="zh-CN"><head><title>Still / 交互测试页</title><link rel="stylesheet" href="/style.css"></head><body><header><strong>STILL — A SMALL STUDIO</strong><button>展开菜单</button></header><main><h1>Make space<br>for good things.</h1><p>这是留页的本地测试页面，用来检查清晰度、滚动拼接和页面存档。</p><p id="menu" hidden>菜单已展开 · Projects / About / Contact</p><span class="orb"></span><div class="art">Stay curious.</div><section class="section">01 / 留住画面<img src="/icon.png" alt="测试图标" width="80"></section><section class="section">02 / 留住过程</section><section class="section">03 / 留住灵感</section></main><script src="/demo.js"></script></body></html>');
}).listen(38478,'127.0.0.1');
console.log('UI fixtures: 38477 (isolated library), 38478 (test webpage)');
