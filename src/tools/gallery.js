import fs from 'fs/promises'
import path from 'path'
import { z } from 'zod'
import { textResult, ResolveError } from '../helpers/errors.js'
import { fetchPublicUrl } from '../helpers/fetchPublicUrl.js'
import { splitTool } from './splitTool.js'

const extensionToContentType = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif'
}

const contentTypeToExtension = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif'
}

const allowedExtensionsNote = Object.keys(extensionToContentType).map(ext => '.' + ext).join(', ')

function contentTypeFromName (name) {
  const ext = name.includes('.') ? name.split('.').pop().toLowerCase() : ''
  return extensionToContentType[ext]
}

// Turns whichever of imageUrl / imagePath / imageBase64 was given into the raw bytes to upload,
// so the caller never has to download or base64-encode an image itself.
async function resolveUploadFile (args, hosted) {
  const sources = ['imageUrl', 'imagePath', 'imageBase64'].filter(key => args[key])
  if (sources.length !== 1) {
    throw new ResolveError(`Provide exactly one of ${hosted ? 'imageUrl or imageBase64' : 'imageUrl, imagePath, or imageBase64'}.`)
  }

  if (args.imageUrl) {
    let res
    try {
      res = hosted ? await fetchPublicUrl(args.imageUrl) : await fetch(args.imageUrl)
    } catch (err) {
      throw new ResolveError(`Could not fetch imageUrl: ${err.message}`)
    }
    if (!res.ok) {
      throw new ResolveError(`Could not fetch imageUrl: the server responded ${res.status}.`)
    }
    const buffer = Buffer.from(await res.arrayBuffer())
    const urlPath = new URL(args.imageUrl).pathname
    const headerType = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase()
    const contentType = contentTypeFromName(urlPath) || (contentTypeToExtension[headerType] ? headerType : undefined)
    if (!contentType) {
      throw new ResolveError(`Could not tell the image type from imageUrl - it must be a ${allowedExtensionsNote} image.`)
    }
    const filename = path.basename(urlPath) || `image.${contentTypeToExtension[contentType]}`
    return { buffer, filename, contentType }
  }

  if (args.imagePath) {
    const contentType = contentTypeFromName(args.imagePath)
    if (!contentType) {
      throw new ResolveError(`imagePath must end in ${allowedExtensionsNote}.`)
    }
    let buffer
    try {
      buffer = await fs.readFile(args.imagePath)
    } catch (err) {
      throw new ResolveError(`Could not read imagePath: ${err.message}`)
    }
    return { buffer, filename: path.basename(args.imagePath), contentType }
  }

  if (!args.imageFileName) {
    throw new ResolveError('imageFileName is required when uploading with imageBase64.')
  }
  const contentType = contentTypeFromName(args.imageFileName)
  if (!contentType) {
    throw new ResolveError(`imageFileName must end in ${allowedExtensionsNote}.`)
  }
  return { buffer: Buffer.from(args.imageBase64, 'base64'), filename: args.imageFileName, contentType }
}

function formatFolder (folder) {
  return `"${folder.name}" (id ${folder._id})${folder.parentFolderId ? '' : ' - top level'}`
}

function formatImage (image) {
  return `"${image.name}" (id ${image._id}) - ${image.url}`
}

function formatList (items, formatItem, count, label) {
  if (count === 0) {
    return `No ${label} here.`
  }
  const lines = items.map(formatItem).join('\n')
  return `${count} ${label}:\n${lines}${count > items.length ? '\n(more not shown)' : ''}`
}

function withGalleryHeader (text, list, atTopLevel) {
  if (atTopLevel && list.galleryName) {
    return `Project folder: "${list.galleryName}"\n${text}`
  }
  return text
}

// The top level of the gallery IS the project's own folder, which the API never returns as an item
// (it has no usable id - you reach it by omitting parentFolderId). List it explicitly so it shows up
// alongside the folders sitting inside it.
function formatTopLevelFolders (list) {
  const projectRow = `"${list.galleryName}" - the project folder itself, i.e. this top level (target it by omitting parentFolderId; it can't be renamed or deleted)`
  const lines = [projectRow, ...list.items.map(formatFolder)].join('\n')
  const more = list.count > list.items.length ? '\n(more not shown)' : ''
  return `${list.count + 1} folder(s):\n${lines}${more}`
}

export function createGalleryTools ({ client, hosted }) {
  const topLevel = 'The gallery includes the project\'s own folders and any account-wide shared folder (one usable from every project in the account, e.g. "Company Logos") - but never another project\'s own private folders. The top level is this project\'s own space: it has no folder id of its own and can\'t be renamed or deleted - omit parentFolderId to work there.'
  return [
    ...splitTool({
      inputSchema: {
        parentFolderId: z.string().optional(),
        folderId: z.string().optional().describe('Required - the folder to act on. Get it from list_gallery_folders.'),
        imageId: z.string().optional().describe('Required - the image to act on. Get it from list_gallery_images.'),
        name: z.string().optional(),
        imageUrl: z.string().optional().describe('An http(s) URL to fetch the image from. Use this for an image that is already on the web: pass the link directly, do not download or encode it yourself.'),
        imagePath: z.string().optional().describe('A path to an image file on this machine. Use this for a local file: pass the path directly, do not read or encode it yourself.'),
        imageBase64: z.string().optional().describe('Fallback - the raw image bytes, base64-encoded. Only use this when there is no URL or local path, e.g. an image pasted straight into the chat. Requires imageFileName.'),
        imageFileName: z.string().optional().describe('Required only with imageBase64: a filename ending in .jpg, .jpeg, .png, or .gif, used to determine the image type.')
      },
      handler: async (args) => {
        if (args.action === 'list_folders') {
          const list = await client.get('/gallery/folders', { parentFolderId: args.parentFolderId, limit: 30 })
          if (!args.parentFolderId && list.galleryName) {
            return textResult(formatTopLevelFolders(list))
          }
          return textResult(formatList(list.items, formatFolder, list.count, 'folder(s)'))
        }

        if (args.action === 'create_folder') {
          const result = await client.post('/gallery/folders', { name: args.name, parentFolderId: args.parentFolderId })
          return textResult(`Created folder ${formatFolder(result)}.`)
        }

        if (args.action === 'rename_folder') {
          if (!args.folderId) {
            throw new ResolveError('folderId is required.')
          }
          const result = await client.patch(`/gallery/folders/${args.folderId}`, { name: args.name })
          return textResult(`Renamed folder to ${formatFolder(result)}.`)
        }

        if (args.action === 'delete_folder') {
          if (!args.folderId) {
            throw new ResolveError('folderId is required.')
          }
          await client.del(`/gallery/folders/${args.folderId}`)
          return textResult('Deleted the folder, along with everything nested inside it.')
        }

        if (args.action === 'list_images') {
          const list = await client.get('/gallery/images', { parentFolderId: args.parentFolderId, limit: 30 })
          return textResult(withGalleryHeader(formatList(list.items, formatImage, list.count, 'image(s)'), list, !args.parentFolderId))
        }

        if (args.action === 'upload_image') {
          const file = await resolveUploadFile(args, hosted)
          const result = await client.postForm('/gallery/images', {
            fields: { name: args.name, parentFolderId: args.parentFolderId },
            file: { fieldName: 'image', ...file }
          })
          return textResult(`Uploaded image ${formatImage(result)}.`)
        }

        if (args.action === 'rename_image') {
          if (!args.imageId) {
            throw new ResolveError('imageId is required.')
          }
          const result = await client.patch(`/gallery/images/${args.imageId}`, { name: args.name })
          return textResult(`Renamed image to ${formatImage(result)}.`)
        }

        if (!args.imageId) {
          throw new ResolveError('imageId is required.')
        }
        await client.del(`/gallery/images/${args.imageId}`)
        return textResult('Deleted the image.')
      }
    }, [
      {
        name: 'list_gallery_folders',
        title: 'List gallery folders',
        description: `Lists folders in this project's image gallery - a folder tree of images (logos, product photos, etc.) used when building emails. ${topLevel} At the top level, the project folder itself is listed first (no id - reach it by omitting parentFolderId), followed by the project's own top-level folders and any shared ones.`,
        fixed: { action: 'list_folders' },
        params: { parentFolderId: 'The folder to list inside. Omit for the top level of the gallery.' }
      },
      {
        name: 'list_gallery_images',
        title: 'List gallery images',
        description: `Lists images in one folder of this project's image gallery, with their URLs. ${topLevel} At the top level the list starts with a "Project folder: <name>" line.`,
        fixed: { action: 'list_images' },
        params: { parentFolderId: 'The folder to list inside. Omit for the top level of the gallery.' }
      },
      {
        name: 'create_gallery_folder',
        title: 'Create a gallery folder',
        description: `Creates a folder in this project's image gallery. ${topLevel}`,
        fixed: { action: 'create_folder' },
        required: ['name'],
        params: { name: 'Required - the new folder\'s name.', parentFolderId: 'The folder to create it in. Omit for the top level of the gallery.' }
      },
      {
        name: 'rename_gallery_folder',
        title: 'Rename a gallery folder',
        description: 'Renames a folder in this project\'s image gallery.',
        fixed: { action: 'rename_folder' },
        required: ['folderId', 'name'],
        params: { folderId: true, name: 'Required - the new name.' }
      },
      {
        name: 'delete_gallery_folder',
        title: 'Delete a gallery folder',
        description: 'Deletes a folder from this project\'s image gallery, along with every folder and image inside it.',
        fixed: { action: 'delete_folder' },
        required: ['folderId'],
        params: { folderId: true }
      },
      {
        name: 'upload_gallery_image',
        title: 'Upload an image to the gallery',
        description: `Adds an image to this project's image gallery. Pass a web link (imageUrl)${hosted ? '' : ' or a local file path (imagePath)'} directly - the server fetches the bytes itself, so you never need to download or base64-encode anything.`,
        fixed: { action: 'upload_image' },
        params: { imageUrl: true, imagePath: true, imageBase64: true, imageFileName: true, name: 'Gallery display name. Defaults to the file name.', parentFolderId: 'The folder to put it in. Omit for the top level of the gallery.' }
      },
      {
        name: 'rename_gallery_image',
        title: 'Rename a gallery image',
        description: 'Renames an image in this project\'s image gallery.',
        fixed: { action: 'rename_image' },
        required: ['imageId', 'name'],
        params: { imageId: true, name: 'Required - the new name.' }
      },
      {
        name: 'delete_gallery_image',
        title: 'Delete a gallery image',
        description: 'Deletes an image from this project\'s image gallery. Emails that already use its URL may show a broken image.',
        fixed: { action: 'delete_image' },
        required: ['imageId'],
        params: { imageId: true }
      }
    ])
  ]
}
