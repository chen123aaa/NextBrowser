declare module "react" { export function useState<T>(initial:T): [T,(v:T|((x:T)=>T))=>void]; export function useEffect(fn:()=>void|(()=>void), deps?:unknown[]):void; export function useRef<T>(initial:T):{current:T}; const React:any; export default React; }
declare module "react-dom/client" { export function createRoot(el:Element):{render(node:any):void}; }
declare module "react/jsx-runtime" { export const jsx:any; export const jsxs:any; export const Fragment:any; }
declare module "*.css";
namespace JSX { interface IntrinsicElements { [key:string]: any } }
