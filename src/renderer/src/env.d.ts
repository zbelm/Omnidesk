// Vite asset imports that return a URL string (used for the pdf.js worker).
declare module '*?url' {
  const url: string
  export default url
}
