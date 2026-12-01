export const courseNameAr = 'دورة الناشئة في جامع البوطي'
export const courseNameArCompact = 'دورة الناشئة'
export const courseNameEn = 'Al-Bouti Mosque Youth Course'

export function courseName(ar: boolean) {
  return ar ? courseNameAr : courseNameEn
}
