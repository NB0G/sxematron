export type Point={x:number;y:number};
export type Primitive={id:string;kind:'line'|'polyline'|'rectangle'|'circle'|'arc'|'polygon'|'text'|'group';x?:number;y?:number;x2?:number;y2?:number;width?:number;height?:number;r?:number;start?:number;end?:number;text?:string;align?:'left'|'center'|'right';points?:Point[];children?:Primitive[];rotation?:number;mirror?:boolean};
export type Pin={number:string;x:number;y:number;side:'left'|'right'|'top'|'bottom';length?:number};
export type Section={section_id:string;graphics:Primitive[];pins:Pin[];sheetDrawing?:{crowded:string[]}};
export type Variant={variant_code:string;name:string;sections:Section[]};
/** Procurement data is independent of the graphic symbol and its variants. */
export type PartDetails={manufacturer?:string;part_number?:string;package?:string;tolerance?:string;power?:string;voltage?:string;description?:string;note?:string};
export type PartOption=PartDetails&{id:string;value?:string};
export type ComponentDefinition={format_version:'1.0';component_code:string;name:string;category:string;positional_prefix:string;description?:string;part?:PartDetails;part_options?:PartOption[];rotationLocked?:boolean;physical_pins:{number:string}[];variants:Variant[]};
export type Placement={sheet_id?:string;tag?:string;position?:Point;locked?:boolean;fixed?:boolean;rotation?:number;autoRotation?:boolean;mirror?:boolean;relative?:boolean};
export type Instance={id:string;component_code:string;variant_code:string;value?:string;part?:PartDetails;part_option_id?:string;tag?:string;designator?:string;definition_fingerprint?:string;sections:Record<string,Placement>};
export type Terminal={instance_id:string;number:string};
export type Net={id:string;name?:string;sheet_id?:string;manual?:boolean;render:'wire'|'label'|'auto';role?:'signal'|'positive_supply'|'negative_supply'|'ground';pins:Terminal[]};
export type Group={id:string;tag:string;sheet_id?:string;position?:Point;locked?:boolean;order?:number;flow?:'input'|'branch'|'output'|'support'};
export type Sheet={id:string;title?:string};
export type WireRoute={id:string;net_id:string;sheet_id:string;points:Point[];locked?:boolean};
export type SheetLink={id:string;from_net:string;to_net:string};
export type LabelPosition={peerSheet?:string;pairId?:string;net_id:string;instance_id:string;number:string;position:Point;locked?:boolean};
export type RepeatTemplate={id:string;components:Instance[];nets:Net[];ports:Record<string,Terminal[]>};
export type RepeatInstance={id:string;template_id:string;count:number;tag?:string;sheet_id?:string;connections?:Record<string,string>};
export type Schematic={format_version:'1.0';document:{title:string;designation:string;author?:string;checked?:string;approved?:string;organization?:string;date?:string};sheets:Sheet[];groups:Group[];components:Instance[];nets:Net[];sheet_links?:SheetLink[];no_connect?:Terminal[];templates?:RepeatTemplate[];repeat_instances?:RepeatInstance[];layout:{mode:'mixed';unit:'mm';settings?:RoutingSettings;routes:WireRoute[];labels?:LabelPosition[]}};
export type Issue={severity:'error'|'warning';code:string;message:string;path?:string;sheet_id?:string;net_id?:string;point?:Point;pins?:Terminal[];obstacle?:string;obstacles?:string[];bounds?:{x:number;y:number;right:number;bottom:number};reason?:string};
export type RoutingTrial={
 phase:'sheet'|'placement';
 sheet_id:string;
 candidate:string;
 improved?:boolean;
 issues:Issue[];
};
export type RoutingTrace=(trial:RoutingTrial)=>void;
export type PlacedSection={key:string;instance:Instance;section:Section;placement:Placement;sheet_id:string;position:Point;rotation:number;mirror:boolean;width:number;height:number;label_padding?:Partial<Record<'left'|'right'|'top'|'bottom',number>>};
export type Resolved={quality?:import('./quality.js').SchematicQuality;diagnostics?:Issue[];schematic:Schematic;sections:PlacedSection[];routes:WireRoute[];issues:Issue[];labels:RenderedLabel[]};
export type RenderedLabel={net_id:string;sheet_id:string;point:Point;text:string;role?:Net['role'];pin?:Terminal;continuation?:boolean;unpaired?:boolean;peerSheet?:string;pairId?:string;bridge?:{point:Point;text:string;routeId:string};approach?:'left'|'right'|'down'|'up';alignLeft?:boolean;textShift?:number};
export type Library=ComponentDefinition[];
export const groupTag=(a:Pick<PlacedSection,'placement'|'instance'>)=>a.placement.tag??a.instance.tag;


export type RoutingSettings={iterations?:number;bodyClearance?:number;wireDensity?:number;freedom?:number;designatorOrder?:'right-to-left'|'left-to-right'};
export const routingLimits={
 iterations:{min:1,max:8,default:5},
 bodyClearance:{min:0.5,max:5,default:1.25},
 wireDensity:{min:0,max:100,default:50},
 freedom:{min:0,max:100,default:25}
} as const;

/** Projects that have no initial positions may be freely arranged. */
export function effectiveFreedom(schematic:Schematic):number{
 if(schematic.layout.settings?.freedom!==undefined)return schematic.layout.settings.freedom;
 const placed=schematic.components.some(component=>Object.values(component.sections).some(section=>section.position))||
   schematic.groups.some(group=>group.position);
 return placed?routingLimits.freedom.default:routingLimits.freedom.max;
}

/** Called after schema validation. An omitted option and its explicit default are identical. */
export function routingSettings(layout:Schematic['layout']):Required<RoutingSettings>{
 return {
  iterations:layout.settings?.iterations??routingLimits.iterations.default,
  bodyClearance:layout.settings?.bodyClearance??routingLimits.bodyClearance.default,
  wireDensity:layout.settings?.wireDensity??routingLimits.wireDensity.default,
  designatorOrder:layout.settings?.designatorOrder??'right-to-left',
  freedom:layout.settings?.freedom??routingLimits.freedom.default
 };
}
