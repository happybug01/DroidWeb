declare module 'node-pty' {
  export type IPty = any;
  export function spawn(file: string, args: string[] | string, options: any): IPty;
  const pty: any;
  export default pty;
}
