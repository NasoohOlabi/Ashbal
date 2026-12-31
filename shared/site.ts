// Vite and the PDF renderer resolve this import to the selected profile.
// Direct imports in unbundled tests use the original site.
export { default as site } from '#site-profile' with { type: 'json' }

export function siteDescription(name: string, arabic: boolean) {
  return arabic
    ? `تعرّف على ${name} لتلاوة القرآن ومحاورها. يمكن للطلاب والمعلمين تسجيل الدخول إلى التطبيق.`
    : `Learn about the ${name} and its outline. Students and teachers can sign in to the app.`
}
