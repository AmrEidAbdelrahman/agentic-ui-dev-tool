// esbuild loads the player's stylesheet as text (build.mjs).
declare module '*.css' {
  const css: string;
  export default css;
}
