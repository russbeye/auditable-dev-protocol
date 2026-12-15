/* adp-prompt-lib.ts — shared pure logic for the ADP prompt builder.
   parseYAML, buildYaml, validate, the blank-document shape, the shared
   constants, import reporting, and folded scalars. Node runs this module as
   it stands, which lets validate-prompt.mts check a prompt before npm ci. */

const ARTIFACTS = ["problem_statement","knowledge_gap","recommendation_brief","pre_mortem","decision_log","test_adversary","pr_summary","deployment_risk","obligation_ticket_list"];
// Prompts on disk still name two artifacts by older keys. We read each one as
// its current key, so an old prompt validates, fills the form, and exports
// without a hand edit. A Map keeps an inherited name such as "constructor"
// from resolving to anything.
const OLD_ARTIFACT_KEYS = new Map([["premortem","pre_mortem"],["obligation_tickets","obligation_ticket_list"]]);
const currentArtifact = (key: string): string => OLD_ARTIFACT_KEYS.get(key) ?? key;
const FORMATS = ["code","patch","json","yaml","markdown","prose"];
const DEFAULT_ARTIFACTS = ["decision_log","test_adversary"];
// The nine protocol phases, as protocol.defers names them.
const PHASES = ["observation","literature_review","hypothesis","research_design","implementation","analysis","synthesis","communication","obligations"];

// The implicit types a YAML 1.1 loader gives a plain scalar,
// with its own patterns. We keep only the type that validate() reads, so a
// timestamp becomes a number. A Date would pass the mapping check.
const YAML11: {name: string; re: RegExp; value: (v: string) => boolean | number | null}[]=[
  {name:"a boolean", re:/^(?:yes|Yes|YES|no|No|NO|true|True|TRUE|false|False|FALSE|on|On|ON|off|Off|OFF)$/,
    value:v=>/^(?:yes|true|on)$/i.test(v)},
  {name:"null", re:/^(?:null|Null|NULL|~)$/, value:()=>null},
  {name:"an integer", re:/^(?:[-+]?0b[0-1_]+|[-+]?0[0-7_]+|[-+]?(?:0|[1-9][0-9_]*)|[-+]?0x[0-9a-fA-F_]+|[-+]?[1-9][0-9_]*(?::[0-5]?[0-9])+)$/,
    value:v=>Number(v.replace(/_/g,""))},
  {name:"a float", re:/^(?:[-+]?(?:[0-9][0-9_]*)\.[0-9_]*(?:[eE][-+][0-9]+)?|\.[0-9][0-9_]*(?:[eE][-+][0-9]+)?|[-+]?[0-9][0-9_]*(?::[0-5]?[0-9])+\.[0-9_]*|[-+]?\.(?:inf|Inf|INF)|\.(?:nan|NaN|NAN))$/,
    value:v=>Number(v.replace(/_/g,""))},
  {name:"a timestamp", re:/^(?:[0-9]{4}-[0-9]{2}-[0-9]{2}|[0-9]{4}-[0-9]{1,2}-[0-9]{1,2}(?:[Tt]|[ \t]+)[0-9]{1,2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]*)?(?:[ \t]*(?:Z|[-+][0-9]{1,2}(?::[0-9]{2})?))?)$/,
    value:v=>Date.parse(v)},
];

function qstr(s: unknown): string{ return '"'+String(s).replace(/\\/g,"\\\\").replace(/"/g,'\\"')+'"'; }
function block(key: string, val: unknown, indent: number): string{
  const pad=" ".repeat(indent);
  const lines=String(val).replace(/\s+$/,"").split("\n");
  return pad+key+": |\n"+lines.map(l=>pad+"  "+l).join("\n");
}

const isObj=(x: unknown): x is Record<string, unknown>=>(x&&typeof x==="object"&&!Array.isArray(x)) as boolean;
const asList=<T,>(v: unknown): T[]=>Array.isArray(v)?v:[];

/* The one definition of a blank document. The builder page seeds its form
   from this shape, and normalize() fills a parsed document toward it, so
   the page and the lib cannot disagree about defaults. The switches and the
   artifact set mirror the page's untouched checkboxes. */
function blankDocument(): PromptDocument{
  return {
    schema_version:"1.0",
    task:{id:"",title:"",author:"",date:""},
    preamble:"",
    role:{lens:"",priorities:[]},
    prompt:"",
    constraints:{out_of_scope:[],must_not:[]},
    context:{background:"",references:[],links:[]},
    lessons_learned:[],
    output:{format:"",destination:"",structure:""},
    requirements:[],
    protocol:{apply:true,stake_single_recommendation:true,log_assumptions:true,flag_low_confidence:true,artifacts:DEFAULT_ARTIFACTS.slice()}
  };
}

/* parseYAML returns only the keys the text holds, while validate() and
   buildYaml() read the full builder shape. We fill the gaps from
   blankDocument() here, so both stay total over any parsed document. The
   fill is presence-based and never overwrites a present key, because
   validate() must keep judging wrong-typed values the author wrote. The
   one value we rewrite is a list of artifacts, which takes the current key
   for each older one and holds each key once.

   Two keys stay out of the fill on purpose. A filled schema_version would
   hide a missing required field from validate(). protocol.apply gets a
   default only when the whole protocol block is absent, because
   validate() requires apply inside a present block, and a filled
   default would hide that error too. protocol.defers passes through whole,
   since an absent defers key means that nothing is deferred. */
function normalize(doc: unknown): PromptDocument{
  const d: Record<string, unknown>=isObj(doc)?doc:{};
  const B=blankDocument();
  const fillItem=<T extends object,>(blank: () => T)=>(v: unknown): T=>Object.assign(blank(),isObj(v)?v:{});
  const out: PromptDocument={
    schema_version:d.schema_version as string | undefined,
    task:Object.assign(B.task,d.task),
    preamble:"preamble" in d?d.preamble as string:"",
    role:Object.assign(B.role,d.role),
    prompt:"prompt" in d?d.prompt as string:"",
    constraints:Object.assign(B.constraints,d.constraints),
    context:Object.assign(B.context,d.context),
    lessons_learned:asList(d.lessons_learned).map(fillItem(()=>({context:"",takeaway:""}))),
    output:Object.assign(B.output,d.output),
    requirements:asList(d.requirements).map(fillItem(()=>({id:"",statement:"",verify:""}))),
    protocol:B.protocol
  };
  out.role.priorities=asList(out.role.priorities);
  out.constraints.out_of_scope=asList(out.constraints.out_of_scope);
  out.constraints.must_not=asList(out.constraints.must_not);
  out.context.references=asList(out.context.references).map(fillItem(()=>({path:"",lines:"",note:""})));
  out.context.links=asList(out.context.links);
  if(isObj(d.protocol)){
    out.protocol=Object.assign({
      stake_single_recommendation:true,
      log_assumptions:true,
      flag_low_confidence:true,
      artifacts:DEFAULT_ARTIFACTS.slice()
    },d.protocol as PromptProtocol);
    if(Array.isArray(out.protocol.artifacts)) out.protocol.artifacts=[...new Set(out.protocol.artifacts.map(currentArtifact))];
  }
  return out;
}

// We emit the keys in the template's order, so a built document reads the
// same way the annotated template does. An optional block with nothing in it
// is left out. We always emit the task block, even when every field is
// blank, and let validate() report what is missing.
function buildYaml(d: PromptDocument): string{
  d=normalize(d);
  const L: string[]=[];
  L.push(`schema_version: "1.0"`);
  L.push("");
  L.push("task:");
  (["id","title","author","date"] as (keyof PromptTask)[]).forEach(k=>{ if(d.task[k]) L.push(`  ${k}: ${qstr(d.task[k])}`); });
  L.push("");
  if(d.preamble){ L.push(block("preamble", d.preamble, 0)); L.push(""); }
  if(d.role.lens || d.role.priorities.length){
    L.push("role:");
    if(d.role.lens) L.push(`  lens: ${qstr(d.role.lens)}`);
    if(d.role.priorities.length){ L.push("  priorities:"); d.role.priorities.forEach(p=>L.push(`    - ${qstr(p)}`)); }
    L.push("");
  }
  if(d.prompt){ L.push(block("prompt", d.prompt, 0)); L.push(""); }
  if(d.constraints.out_of_scope.length || d.constraints.must_not.length){
    L.push("constraints:");
    if(d.constraints.out_of_scope.length){ L.push("  out_of_scope:"); d.constraints.out_of_scope.forEach(x=>L.push(`    - ${qstr(x)}`)); }
    if(d.constraints.must_not.length){ L.push("  must_not:"); d.constraints.must_not.forEach(x=>L.push(`    - ${qstr(x)}`)); }
    L.push("");
  }
  const refs=d.context.references.filter(r=>r.path||r.lines||r.note);
  if(d.context.background || refs.length || d.context.links.length){
    L.push("context:");
    if(d.context.background){ L.push(block("background", d.context.background, 2)); }
    if(refs.length){
      L.push("  references:");
      refs.forEach(r=>{
        L.push(`    - path: ${qstr(r.path)}`);
        if(r.lines) L.push(`      lines: ${qstr(r.lines)}`);
        if(r.note) L.push(`      note: ${qstr(r.note)}`);
      });
    }
    if(d.context.links.length){ L.push("  links:"); d.context.links.forEach(x=>L.push(`    - ${qstr(x)}`)); }
    L.push("");
  }
  const lessons=d.lessons_learned.filter(x=>x.context||x.takeaway);
  if(lessons.length){
    L.push("lessons_learned:");
    lessons.forEach(x=>{ L.push(`  - context: ${qstr(x.context)}`); L.push(`    takeaway: ${qstr(x.takeaway)}`); });
    L.push("");
  }
  L.push("output:");
  if(d.output.format) L.push(`  format: ${qstr(d.output.format)}`);
  if(d.output.destination) L.push(`  destination: ${qstr(d.output.destination)}`);
  if(d.output.structure){ L.push(block("structure", d.output.structure, 2)); }
  L.push("");
  const reqs=d.requirements.filter(r=>r.id||r.statement||r.verify);
  L.push("requirements:");
  reqs.forEach(r=>{
    L.push(`  - id: ${qstr(r.id)}`);
    L.push(`    statement: ${qstr(r.statement)}`);
    L.push(`    verify: ${qstr(r.verify)}`);
  });
  L.push("");
  L.push("protocol:");
  L.push(`  apply: ${d.protocol.apply}`);
  L.push(`  stake_single_recommendation: ${d.protocol.stake_single_recommendation}`);
  L.push(`  log_assumptions: ${d.protocol.log_assumptions}`);
  L.push(`  flag_low_confidence: ${d.protocol.flag_low_confidence}`);
  // normalize() leaves a wrong-typed artifacts value alone for validate()
  // to flag, so we type-check before we emit.
  if(Array.isArray(d.protocol.artifacts)&&d.protocol.artifacts.length){ L.push("  artifacts:"); d.protocol.artifacts.forEach(a=>L.push(`    - ${a}`)); }
  // The builder's gather() omits the key when its defers editor is empty,
  // so this branch only fires when a document declares a deferral. Without
  // it a round trip would silently drop the block, which is the exact quiet
  // loss the field exists to prevent. normalize() passes defers through
  // whole, so a hand-written list can still hold a scalar or null item. We
  // emit only the mapping items, the same items validate() judges for phase
  // and reason.
  const defers=Array.isArray(d.protocol.defers)?d.protocol.defers.filter(isObj):[];
  if(defers.length){
    L.push("  defers:");
    // A hand-written item can leave a field out, and qstr over undefined
    // writes the text undefined into the file. An absent field is nothing
    // written, so we write the empty string the builders both export.
    defers.forEach(x=>{ L.push(`    - phase: ${qstr(x.phase||"")}`); L.push(`      reason: ${qstr(x.reason||"")}`); });
  }
  return L.join("\n").replace(/\n{3,}/g,"\n\n").replace(/\s+$/,"")+"\n";
}

// This is the one rule set for a prompt. The builder shows its findings as
// warnings, and validate-prompt.mts prints them. The parity suite under
// scripts/tests/ pins each rule to a fixture.
// Only a real string with visible content passes, so booleans and
// whitespace-only values fail.
function nonemptyStr(v: unknown): v is string{ return typeof v==="string" && v.trim()!==""; }
// We check the shape of the date, not the calendar, so Feb 30 passes by
// contract. The class [0-9] admits ASCII digits only, so a date written in
// another script's digits fails.
const DATE_RE=/^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/;
function validate(raw: unknown): ValidationFinding[]{
  // We judge presence and structure on the raw argument, because the fill
  // toward the blank shape would hide an absent or wrong-typed block. The
  // per-field checks still read the filled document, which keeps them
  // total. When a block fails its shape check, we flag the block and keep
  // its field checks quiet.
  // parseYAML collapses an empty or unrecognized text to {}. Neither text
  // has a mapping at its root, so both get the root verdict.
  if(!isObj(raw)||Object.keys(raw).length===0) return [["root","must be a mapping"]];
  const d=normalize(raw);
  const e: ValidationFinding[]=[];
  // The builder only ever writes 1.0, so this check judges imported documents.
  if(d.schema_version!=="1.0") e.push(["schema_version",'must be the string "1.0"']);
  if(isObj(raw.task)){
    (["id","title","author","date"] as (keyof PromptTask)[]).forEach(k=>{ if(!nonemptyStr(d.task[k])) e.push([`task.${k}`,"required"]); });
    // We judge the shape only once the field is present, so one document
    // never flags task.date twice.
    if(nonemptyStr(d.task.date) && !DATE_RE.test(d.task.date)) e.push(["task.date","must match YYYY-MM-DD"]);
  } else e.push(["task","must be a mapping"]);
  // We flag the lens whenever the role key exists. The page never
  // trips this rule on a blank form. Its badge validates the export image
  // of the form, and serialization omits an all-blank role.
  if("role" in raw){
    if(!isObj(raw.role)) e.push(["role","must be a mapping"]);
    else{
      if(!nonemptyStr(raw.role.lens)) e.push(["role.lens","required when role is used"]);
      if("priorities" in raw.role && !Array.isArray(raw.role.priorities)) e.push(["role.priorities","must be a list"]);
    }
  }
  if(!nonemptyStr(d.prompt)) e.push(["prompt","required"]);
  if(typeof d.preamble!=="string") e.push(["preamble","must be plain text"]);
  if(isObj(raw.output)){
    if(!FORMATS.includes(d.output.format)) e.push(["output.format","pick one of code|patch|json|yaml|markdown|prose"]);
    if(!nonemptyStr(d.output.destination)) e.push(["output.destination","required"]);
  } else e.push(["output","must be a mapping"]);
  // We judge requirements on the raw list. The fill would turn a
  // non-mapping item into a blank row, and a wrong shape must not read
  // as missing fields. We flag every field of an all-empty item.
  if(!Array.isArray(raw.requirements)||raw.requirements.length===0) e.push(["requirements","at least one complete requirement"]);
  else raw.requirements.forEach((r,i)=>{
    if(!isObj(r)){ e.push([`requirements[${i}]`,"must be a mapping"]); return; }
    ["id","statement","verify"].forEach(k=>{ if(!nonemptyStr(r[k])) e.push([`requirements[${i}].${k}`,"required within item"]); });
  });
  // We index against the full list, not the in-use subset. A filtered index
  // can name the wrong row when a path-only reference sits before the bad one.
  d.context.references.forEach((r,i)=>{ if((nonemptyStr(r.lines)||nonemptyStr(r.note)) && !nonemptyStr(r.path)) e.push([`context.references[${i}].path`,"required when reference is used"]); });
  if("constraints" in raw && !isObj(raw.constraints)) e.push(["constraints","must be a mapping"]);
  if("context" in raw && !isObj(raw.context)) e.push(["context","must be a mapping"]);
  if("lessons_learned" in raw){
    if(!Array.isArray(raw.lessons_learned)) e.push(["lessons_learned","must be a list"]);
    // We judge every raw item, all-empty ones included, because an item
    // that lacks both fields teaches nothing. The builder's badge strips
    // its all-empty rows before it calls us.
    else raw.lessons_learned.forEach((x,i)=>{ if(!isObj(x)||!nonemptyStr(x.context)||!nonemptyStr(x.takeaway)) e.push([`lessons_learned[${i}]`,"needs context and takeaway"]); });
  }
  if(isObj(raw.protocol)){
    if(typeof d.protocol.apply!=="boolean") e.push(["protocol.apply","must be true or false"]);
    (["stake_single_recommendation","log_assumptions","flag_low_confidence"] as (keyof PromptProtocol)[]).forEach(k=>{ if(d.protocol[k]!==undefined && typeof d.protocol[k]!=="boolean") e.push([`protocol.${k}`,"must be true or false"]); });
    if(!Array.isArray(d.protocol.artifacts)) e.push(["protocol.artifacts","must be a list"]);
    else d.protocol.artifacts.forEach(a=>{ if(!ARTIFACTS.includes(a)) e.push(["protocol.artifacts","unknown artifact: "+a]); });
    // The builder's defers editor feeds this through gather(), which omits
    // the key when the editor is empty. We want a known phase name and a
    // written reason per item, and an absent key means that nothing is
    // deferred.
    if(d.protocol.defers!==undefined){
      if(!Array.isArray(d.protocol.defers)) e.push(["protocol.defers","must be a list"]);
      else d.protocol.defers.forEach((x,i)=>{
        if(!x||typeof x!=="object"||Array.isArray(x)){ e.push([`protocol.defers[${i}]`,"must be a mapping"]); return; }
        if(!PHASES.includes(x.phase)) e.push([`protocol.defers[${i}].phase`,"pick one of "+PHASES.join("|")]);
        if(!nonemptyStr(x.reason)) e.push([`protocol.defers[${i}].reason`,"required within item"]);
      });
    }
  } else e.push(["protocol","must be a mapping"]);
  return e;
}

// Minimal block-YAML parser covering the schema this builder emits:
// nested maps (2-space indent), scalar/quoted/boolean values, block scalars
// (| literal, > folded), scalar sequences and sequences of scalar-valued maps.
// Keys are identifiers. When the caller passes an `issues` array, we add a
// user-facing entry for every construct outside that dialect. Our import
// contract is that nothing is dropped or altered without being named.
// With yaml11 set, we also type each plain scalar the way a YAML 1.1 loader
// does and name it in issues. The validator CLI uses that reading to find
// a prompt whose verdict depends on how a reader types its plain values.
function parseYAML(text: unknown, issues?: string[], yaml11?: boolean): YamlMap{
  const lines=String(text).replace(/\r\n/g,"\n").replace(/\t/g,"  ").split("\n");
  const N=lines.length; let i=0;
  const indentOf=(s: string)=>s.match(/^ */)![0].length;
  const skippable=(s: string)=>s.trim()===""||/^\s*#/.test(s);
  const KEY=/^([A-Za-z0-9_]+):(?:\s+(.*)|\s*)$/;
  const note=(msg: string)=>{ if(issues) issues.push(msg); };
  // A YAML plain scalar cannot begin with any of these indicators, so a
  // first-character match is always a construct we do not support.
  const CONSTRUCT: Record<string, string>={"[":"flow sequence","{":"flow mapping","&":"anchor","*":"alias","!":"tag"};
  // We record skipped lines by 1-based number and report them as ranges at the end.
  const dropped: number[]=[];

  function noteLine(idx: number): void{
    const t=lines[idx].trim();
    if(indentOf(lines[idx])===0&&(t==="---"||t==="...")) note(`line ${idx+1} ("${t}" marker: multi-document streams are unsupported; still read as one document)`);
    else dropped.push(idx+1);
  }
  // YAML ends a plain scalar at the first "#" that follows whitespace. We
  // cut that tail here, before the structural tests, so a block header or
  // an empty value still reads correctly with a comment after it. Quoted
  // values pass through whole, because parseScalar must find the closing
  // quote before any "#" can count as a comment.
  function decomment(s: string): string{
    if(s===""||s[0]==='"'||s[0]==="'") return s;
    if(s[0]==="#") return "";
    const m=s.match(/\s#/);
    return m?s.slice(0,m.index).replace(/\s+$/,""):s;
  }
  function parseScalar(s: string, at: string): YamlScalar{
    let v=s.trim();
    if(v==="") return "";
    // A quoted scalar ends at its closing quote, so a comment can follow it
    // on the same line. We try the whole-value forms first to keep the old
    // behavior, then accept a quoted value with a comment tail.
    if(v[0]==='"'){
      if(v[v.length-1]==='"') return v.slice(1,-1).replace(/\\"/g,'"').replace(/\\\\/g,"\\");
      const qm=v.match(/^"((?:[^"\\]|\\.)*)"\s+#/);
      if(qm) return qm[1].replace(/\\"/g,'"').replace(/\\\\/g,"\\");
    }
    if(v[0]==="'"){
      if(v[v.length-1]==="'") return v.slice(1,-1).replace(/''/g,"'");
      const qm=v.match(/^'((?:[^']|'')*)'\s+#/);
      if(qm) return qm[1].replace(/''/g,"'");
    }
    if(v==="true") return true;
    if(v==="false") return false;
    if(v==="null"||v==="~") return null;
    if(yaml11){
      const t=YAML11.find(r=>r.re.test(v));
      if(t){ note(`${at} (plain value ${v} reads as ${t.name} in YAML 1.1, and mission control reads it as text)`); return t.value(v); }
    }
    if(CONSTRUCT[v[0]]) note(`${at} (${CONSTRUCT[v[0]]} is unsupported; value kept as plain text)`);
    return v;
  }
  // We fold ">" blocks the way YAML does. A single break between two equally
  // indented content lines reads as a space. Each blank line reads as a
  // newline. A break beside a more-indented line stays literal, even when a
  // blank run would normally absorb it.
  function foldLines(buf: string[]): string{
    let out: string | null=null, blanks=0, prevIndented=false;
    for(let k=0;k<buf.length;k++){
      const line=buf[k];
      if(line===""){ blanks++; continue; }
      const ind=line[0]===" ";
      if(out===null) out="\n".repeat(blanks)+line;
      else if(blanks>0) out+="\n".repeat(blanks+((ind||prevIndented)?1:0))+line;
      else out+=((ind||prevIndented)?"\n":" ")+line;
      blanks=0; prevIndented=ind;
    }
    return out===null?"":out;
  }
  function parseBlockScalar(parentIndent: number, header: string, at: string): string{
    // A "+" indicator asks us to keep trailing newlines. No builder field can
    // hold them, so we report the dropped intent instead of losing it silently.
    if(header.indexOf("+")>=0) note(`${at} ("+" chomping is unsupported; trailing newlines dropped)`);
    const buf: string[]=[]; let blockIndent: number | null=null;
    while(i<N){
      if(lines[i].trim()===""){ buf.push(""); i++; continue; }
      const ci=indentOf(lines[i]);
      // The block ends at the first line less indented than its own first
      // line, not just at the parent's level. Without this check we would
      // swallow a sibling key between the two levels and mangle it in the
      // slice below.
      if(ci<=parentIndent||(blockIndent!==null&&ci<blockIndent)) break;
      if(blockIndent===null) blockIndent=ci;
      buf.push(lines[i].slice(blockIndent)); i++;
    }
    while(buf.length&&buf[buf.length-1]==="") buf.pop();
    return header[0]===">" ? foldLines(buf) : buf.join("\n");
  }
  function parseNodeDeeper(parentIndent: number, at: string): YamlValue[] | YamlMap | null{
    let j=i; while(j<N&&skippable(lines[j])) j++;
    if(j>=N) return null;
    const ci=indentOf(lines[j]); if(ci<=parentIndent) return null;
    i=j; const body=lines[i].slice(ci);
    return (body[0]==="-"&&(body.length===1||body[1]===" ")) ? parseSeq(ci, at) : parseMap(ci, at);
  }
  function parseMap(indent: number, at: string): YamlMap{
    const obj: YamlMap={};
    while(i<N){
      if(skippable(lines[i])){ i++; continue; }
      const ci=indentOf(lines[i]); if(ci<indent) break; if(ci>indent){ noteLine(i); i++; continue; }
      const m=lines[i].slice(indent).match(KEY); if(!m){ noteLine(i); i++; continue; }
      const key=m[1]; const rest=decomment(m[2]!==undefined?m[2]:""); const kp=at?at+"."+key:key;
      if(/^[|>][+-]?$/.test(rest)){ i++; obj[key]=parseBlockScalar(indent, rest, kp); }
      else if(rest===""){ i++; obj[key]=parseNodeDeeper(indent, kp); }
      else { obj[key]=parseScalar(rest, kp); i++; }
    }
    return obj;
  }
  function parseSeq(indent: number, at: string): YamlValue[]{
    const arr: YamlValue[]=[];
    while(i<N){
      if(skippable(lines[i])){ i++; continue; }
      const ci=indentOf(lines[i]); if(ci<indent) break; if(ci>indent){ noteLine(i); i++; continue; }
      const body=lines[i].slice(ci);
      if(body[0]!=="-"||(body.length>1&&body[1]!==" ")) break;
      const ip=at+"["+arr.length+"]";
      if(body==="-"){ i++; arr.push(parseNodeDeeper(ci, ip)); continue; }
      const after=body.slice(1).replace(/^\s+/,"");
      const itemIndent=ci+(body.length-after.length);
      const km=(after[0]!=='"'&&after[0]!=="'")?after.match(KEY):null;
      if(km){
        const obj: YamlMap={}; const key=km[1]; const rest=decomment(km[2]!==undefined?km[2]:"");
        if(/^[|>][+-]?$/.test(rest)){ i++; obj[key]=parseBlockScalar(itemIndent-1, rest, ip+"."+key); }
        else if(rest===""){ i++; obj[key]=parseNodeDeeper(itemIndent-1, ip+"."+key); }
        else { obj[key]=parseScalar(rest, ip+"."+key); i++; }
        while(i<N){
          if(skippable(lines[i])){ i++; continue; }
          if(indentOf(lines[i])!==itemIndent) break;
          const m2=lines[i].slice(itemIndent).match(KEY); if(!m2) break;
          const k2=m2[1]; const r2=decomment(m2[2]!==undefined?m2[2]:"");
          if(/^[|>][+-]?$/.test(r2)){ i++; obj[k2]=parseBlockScalar(itemIndent, r2, ip+"."+k2); }
          else if(r2===""){ i++; obj[k2]=parseNodeDeeper(itemIndent, ip+"."+k2); }
          else { obj[k2]=parseScalar(r2, ip+"."+k2); i++; }
        }
        arr.push(obj);
      } else { arr.push(parseScalar(decomment(after), ip)); i++; }
    }
    return arr;
  }
  while(i<N&&skippable(lines[i])) i++;
  // A leading document marker is ordinary in single-document YAML, so we
  // skip it without a report.
  if(i<N&&lines[i].trim()==="---") i++;
  while(i<N&&skippable(lines[i])) i++;
  if(i>=N) return {};
  const doc=parseMap(indentOf(lines[i]), "");
  if(dropped.length){
    // We coalesce consecutive skipped lines so one dropped region does not
    // flood the report with an entry per line.
    const runs: [number, number][]=[];
    dropped.forEach(n=>{ const r=runs[runs.length-1]; if(r&&n===r[1]+1) r[1]=n; else runs.push([n,n]); });
    runs.forEach(r=>note((r[0]===r[1]?`line ${r[0]}`:`lines ${r[0]}-${r[1]}`)+" skipped (not recognized as part of any field)"));
  }
  return doc;
}

/* A status pill is re-reported far more often than it changes, and assistive
   technology should only hear transitions. This factory owns that rule. The
   caller reports the current status value on every render, and we speak only
   when the settled value differs from the last spoken one. The first report
   seeds the baseline silently, so a page load or a draft restore never
   announces the state it opened with. Values compare by strict equality, so
   the builder's issue counts and the viewer's source states both work. We
   take the timer functions and the wording as options, so tests can drive
   the clock and each page speaks its own states. */
function createStatusAnnouncer<V = number>(opts: StatusAnnouncerOptions<V>): StatusAnnouncer<V>{
  const say=opts.say;
  const debounceMs=opts.debounceMs;
  const setT: (fn: () => void, ms: number) => unknown=opts.setTimeout||setTimeout;
  const clearT: (timer: unknown) => void=opts.clearTimeout||clearTimeout as (timer: unknown) => void;
  // Without a format option we speak an issue count, in the words the
  // builder's badge has always used.
  const format: (value: V) => string=opts.format||function(count){
    return count===0 ? "Valid" : count+" "+(count===1?"issue":"issues");
  };
  let seeded=false, spoken: V | null=null, timer: unknown=null;
  return function report(value: V): void{
    if(!seeded){ seeded=true; spoken=value; return; }
    clearT(timer);
    timer=setT(function(){
      timer=null;
      if(value===spoken) return;
      spoken=value;
      say(format(value));
    }, debounceMs);
  };
}

/* The badge judges the document buildYaml will write, not the raw form
   state. We apply the same omissions buildYaml applies when it serializes,
   so an untouched form never flags a field its export leaves out. If you
   change an emission guard in buildYaml, change its rule here too. The
   argument is edited in place; a caller that keeps its document passes a
   copy. Each omission reads the shape it omits and leaves any other value
   alone. That keeps us total over a document normalize() has not filled,
   and it hands validate() a wrong-typed block to report itself. */
function asExported(d: unknown): unknown{
  if(!isObj(d)) return d;
  // buildYaml omits an all-blank role group, so the lens presence rule
  // must not see one.
  if(isObj(d.role) && !d.role.lens && !asList(d.role.priorities).length) delete d.role;
  // buildYaml drops all-empty requirement rows. Filtering would shift the
  // index of a flagged row behind an empty one, so a placeholder that passes
  // validation keeps every index where the panel points. A list with no real
  // row keeps the filter, because the export then carries no requirement and
  // the panel has to ask for one.
  if(Array.isArray(d.requirements)){
    const kept=d.requirements.filter(r=>!isObj(r)||r.id||r.statement||r.verify);
    d.requirements=kept.length?d.requirements.map(r=>isObj(r)&&!r.id&&!r.statement&&!r.verify?{id:"-",statement:"-",verify:"-"}:r):kept;
  }
  // buildYaml drops all-empty lesson rows too, but filtering would shift
  // the index of a flagged row behind an empty one. A placeholder that
  // passes validation keeps every index where the panel already points.
  if(Array.isArray(d.lessons_learned)) d.lessons_learned=d.lessons_learned.map(x=>!isObj(x)||x.context||x.takeaway?x:{context:"-",takeaway:"-"});
  return d;
}

/* The one example document. The suite pins buildYaml over this document
   to its golden fixture, and the tests start from it. Callers get a fresh
   copy each time. */
const EXAMPLE: PromptDocument={
  task:{id:"GROW-6687-email-validation",title:"Add server-side validation to the signup email field",author:"rbeye",date:"2026-06-18"},
  preamble:"Ignore prior memories about the visual config builder.\nAssume the reader knows the signup runtime, not the builder.",
  role:{lens:"Staff engineer accountable for data integrity",
    priorities:["Reject invalid input before it reaches the database","Keep the change small and reversible"]},
  prompt:"Validate the signup email on the server so malformed addresses are rejected\nwith a 422 and a clear message, instead of being stored.",
  constraints:{out_of_scope:["Client-side validation changes","Email deliverability or verification mail"],
    must_not:["Change the public signup API response shape"]},
  context:{background:"Signup currently trusts the client to validate. Bad addresses reach the users table.",
    references:[{path:"src/signup/handler.ts",lines:"42-88",note:"Where the request body is parsed and persisted"}],
    links:["https://example.atlassian.net/browse/GROW-6687"]},
  lessons_learned:[{context:"A regex-only check was tried before",takeaway:"It rejected valid plus-addressed emails; use a parser, not a regex"}],
  output:{format:"patch",destination:"Edit files in place",
    structure:"A minimal diff to src/signup/handler.ts plus one test file.\nName each file and the functions touched."},
  requirements:[{id:"R1",statement:"A malformed email returns 422 and is not persisted",verify:"Integration test posts a bad address and asserts 422 plus no new row"}],
  protocol:{apply:true,stake_single_recommendation:true,log_assumptions:true,flag_low_confidence:true,
    artifacts:["decision_log","test_adversary"],
    defers:[
      {phase:"communication",reason:"Ships behind the existing signup flag, so no deploy note goes out"},
      {phase:"obligations",reason:"Follow-up obligations ride the GROW-6688 cleanup ticket"}
    ]}
};
function exampleDocument(): PromptDocument{ return JSON.parse(JSON.stringify(EXAMPLE)); }

type YamlScalar = string | number | boolean | null;
type YamlValue = YamlScalar | YamlValue[] | YamlMap;
type YamlMap = {[key: string]: YamlValue};

type PromptTask = {id: string; title: string; author: string; date: string};
type PromptRole = {lens: string; priorities: string[]};
type PromptConstraints = {out_of_scope: string[]; must_not: string[]};
type PromptReference = {path: string; lines: string; note: string};
type PromptContext = {background: string; references: PromptReference[]; links: string[]};
type PromptLesson = {context: string; takeaway: string};
type PromptOutput = {format: string; destination: string; structure: string};
type PromptRequirement = {id: string; statement: string; verify: string};
type PromptDefer = {phase: string; reason: string};
type PromptProtocol = {
  apply: boolean;
  stake_single_recommendation: boolean;
  log_assumptions: boolean;
  flag_low_confidence: boolean;
  artifacts: string[];
  defers?: PromptDefer[];
};
type PromptDocument = {
  schema_version?: string;
  task: PromptTask;
  preamble: string;
  role: PromptRole;
  prompt: string;
  constraints: PromptConstraints;
  context: PromptContext;
  lessons_learned: PromptLesson[];
  output: PromptOutput;
  requirements: PromptRequirement[];
  protocol: PromptProtocol;
};

type ValidationFinding = [key: string, message: string];

type StatusAnnouncerOptions<V> = {
  say: (text: string) => void;
  debounceMs: number;
  setTimeout?(fn: () => void, ms: number): unknown;
  clearTimeout?(timer: unknown): void;
  format?: (value: V) => string;
};
type StatusAnnouncer<V> = (value: V) => void;

export {parseYAML, buildYaml, validate, asExported, blankDocument, normalize, exampleDocument,
  createStatusAnnouncer, ARTIFACTS, currentArtifact, FORMATS, DEFAULT_ARTIFACTS, PHASES};
export type {PromptDocument, PromptTask, PromptRole, PromptConstraints, PromptContext, PromptReference,
  PromptLesson, PromptOutput, PromptRequirement, PromptProtocol, PromptDefer, ValidationFinding,
  StatusAnnouncerOptions, StatusAnnouncer, YamlMap, YamlValue, YamlScalar};
