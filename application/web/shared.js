const colors=["#b54631","#eb9552","#486e56","#555b93","#e0b64b","#322c31"];
export {colors};
export function plot(canvas,series,labels=false){
 const w=Math.max(200,Math.round(canvas.clientWidth||500)),h=Math.max(45,Math.round(canvas.clientHeight||120)),d=Math.min(window.devicePixelRatio||1,2);
 canvas.width=w*d;canvas.height=h*d;const c=canvas.getContext("2d");c.scale(d,d);
 const x0=labels?38:3,x1=w-6,y0=9,y1=h-(labels?24:5);
 c.font="12px system-ui";c.fillStyle="#526255";c.lineWidth=1;
 for(const n of [0,50,100]){const y=y1-(y1-y0)*n/100;c.strokeStyle="#d7dfd5";c.beginPath();c.moveTo(x0,y);c.lineTo(x1,y);c.stroke();if(labels)c.fillText(n+"%",1,y+4)}
 series.forEach((line,index)=>{c.strokeStyle=index?"#ad5038":"#386647";c.fillStyle=c.strokeStyle;c.lineWidth=2.5;c.beginPath();let start=true;
 line.forEach((v,i)=>{if(v===null){start=true;return}const x=x0+(x1-x0)*i/Math.max(1,line.length-1),y=y1-Math.max(0,Math.min(v,100))/100*(y1-y0);if(start)c.moveTo(x,y);else c.lineTo(x,y);start=false});c.stroke();
 if(line.length===1 && line[0]!==null){c.beginPath();c.arc(x0,y1-line[0]/100*(y1-y0),3,0,Math.PI*2);c.fill()}});
}
