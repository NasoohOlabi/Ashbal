import { site } from '../../shared/site'

export const { nameAr: courseNameAr, shortNameAr: courseNameArCompact, nameEn: courseNameEn } = site

export function courseName(ar: boolean) {
  return ar ? courseNameAr : courseNameEn
}
