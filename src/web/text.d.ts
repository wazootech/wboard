/** An `.svg` file imported `with { type: "text" }` is its text. */
declare module "*.svg" {
  const text: string;
  export default text;
}

/** A `.css` file imported `with { type: "text" }` is its text. */
declare module "*.css" {
  const text: string;
  export default text;
}
