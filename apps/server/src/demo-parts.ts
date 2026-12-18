import type {PartOption} from '../../../packages/core/src/types.js';

const demonstrationNote='Демонстрационный вариант';

function resistor(value:string,packageName:string,code:string,power:string):PartOption{
 return {
  id:'sxematron_demo_r_'+code.toLowerCase(),value,package:packageName,part_number:'DEMO-R-'+code,
  tolerance:'1 %',power,note:demonstrationNote
 };
}

function capacitor(value:string,packageName:string,code:string):PartOption{
 return {
  id:'sxematron_demo_c_'+code.toLowerCase(),value,package:packageName,part_number:'DEMO-C-'+code,
  tolerance:'10 %',voltage:'50 В',note:demonstrationNote
 };
}

export const demoParts:Record<string,PartOption[]>={
 GEN_R:[
  resistor('1 кОм','0603','1K-0603','0,1 Вт'),
  resistor('10 кОм','0603','10K-0603','0,1 Вт'),
  resistor('10 кОм','0805','10K-0805','0,125 Вт')
 ],
 GEN_C:[
  capacitor('10 нФ','0603','10NF-0603'),
  capacitor('100 нФ','0603','100NF-0603'),
  capacitor('1 мкФ','0805','1UF-0805')
 ]
};
