export async function decodeProfilePhotoFile(file: File) {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 8 * 1024 * 1024)
    throw new Error('Invalid photo file')
  return createImageBitmap(file)
}
