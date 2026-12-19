import {drawingTextBounds,type Bounds} from './geometry.js';
import type {Point,RenderedLabel} from './types.js';

export const NET_LABEL_HEIGHT=1.75;
export const LABEL_LEAD=2.5;
export const LABEL_ARROW_HALF_HEIGHT=.75;

export function labelBounds(text:string,point:Point,left:boolean,shift=0):Bounds{
 const b=drawingTextBounds(text,point.x+(left?-1:1),point.y-1.5+shift,NET_LABEL_HEIGHT,left?'right':'left');
 return {x:b.x-.15,right:b.right+.15,y:b.y-.15,bottom:b.bottom+.15};
}

export function labelMarkBounds(point:Point,approach:NonNullable<RenderedLabel['approach']>,ground:boolean):Bounds{
 const {x,y}=point;
 if(ground)return {x:x-3.7,right:x+3.7,y:y-.2,bottom:y+1.45};
 const [dx,dy]={right:[1,0],down:[0,1],left:[-1,0],up:[0,-1]}[approach];
 return {
  x:x-2*Math.max(0,dx)-LABEL_ARROW_HALF_HEIGHT*Math.abs(dy)-.2,right:x-2*Math.min(0,dx)+LABEL_ARROW_HALF_HEIGHT*Math.abs(dy)+.2,
  y:y-2*Math.max(0,dy)-LABEL_ARROW_HALF_HEIGHT*Math.abs(dx)-.2,bottom:y-2*Math.min(0,dy)+LABEL_ARROW_HALF_HEIGHT*Math.abs(dx)+.2
 };
}


export function labelFootprints(label:RenderedLabel):Bounds[]{
 const boxes=label.bridge
  ?[labelMarkBounds(label.bridge.point,'left',false),labelBounds(label.bridge.text,label.bridge.point,false)]
  :[labelMarkBounds(label.point,label.approach??'right',label.role==='ground')];
 if(label.text)boxes.push(labelBounds(label.text,label.point,label.alignLeft??false,label.textShift));
 return boxes;
}
