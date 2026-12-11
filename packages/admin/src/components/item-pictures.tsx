import { IMAGE_TYPES, type Item, type ItemImage, imageSrc } from '@talajs/contracts'
import { Badge } from '@talajs/ui/components/badge'
import { Button } from '@talajs/ui/components/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@talajs/ui/components/card'
import { Input } from '@talajs/ui/components/input'
import { Spinner } from '@talajs/ui/components/spinner'
import { ImagePlus, Star, Trash2 } from 'lucide-react'
import { useRef, useState } from 'react'
import { Confirm } from '@/components/confirm'
import { prepareImage } from '@/lib/images'
import { useAction } from '@/lib/queries'

function Picture({
  item,
  image,
  main,
  canEdit,
}: {
  item: Item
  image: ItemImage
  main: boolean
  canEdit: boolean
}) {
  const [alt, setAlt] = useState(image.alt ?? '')
  const path = `/items/${item.id}/images/${image.id}`
  const update = useAction((patch: { alt?: string | null; position?: number }, { api, tenant }) =>
    api.patch<ItemImage>(tenant.path(path), patch),
  )
  const remove = useAction((_: void, { api, tenant }) => api.del(tenant.path(path)), {
    success: 'Picture removed',
  })
  return (
    <li className="flex flex-col gap-2">
      <div className="relative aspect-square overflow-hidden rounded-md border bg-muted">
        <img
          src={imageSrc(image, 320)}
          srcSet={`${imageSrc(image, 256)} 256w, ${imageSrc(image, 512)} 512w`}
          sizes="160px"
          alt={image.alt ?? ''}
          loading="lazy"
          className="size-full object-cover"
        />
        {main && <Badge className="absolute top-1.5 left-1.5">Main</Badge>}
      </div>
      {canEdit && (
        <>
          <Input
            aria-label="Describe the picture"
            placeholder="Describe it (for screen readers)"
            value={alt}
            onChange={(e) => setAlt(e.target.value)}
            onBlur={() => {
              if (alt.trim() !== (image.alt ?? '')) update.mutate({ alt: alt.trim() || null })
            }}
            maxLength={300}
            className="h-8 text-xs"
          />
          <div className="flex gap-1">
            {!main && (
              <Button
                size="sm"
                variant="ghost"
                className="flex-1"
                disabled={update.isPending}
                onClick={() => update.mutate({ position: 0 })}
              >
                <Star /> Make main
              </Button>
            )}
            <Confirm
              trigger={
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Remove picture"
                  className="ml-auto"
                  disabled={remove.isPending}
                >
                  <Trash2 />
                </Button>
              }
              title="Remove this picture?"
              description="It stops showing everywhere, including the register and any storefront."
              confirmLabel="Remove"
              destructive
              onConfirm={() => remove.mutate()}
            />
          </div>
        </>
      )}
    </li>
  )
}

/** The item's pictures: the first is the main one, used on register tiles and storefronts. */
export function ItemPictures({ item, canEdit }: { item: Item; canEdit: boolean }) {
  const input = useRef<HTMLInputElement>(null)
  const upload = useAction(
    async (files: File[], { api, tenant }) => {
      for (const file of files) {
        const blob = await prepareImage(file)
        await api.upload(tenant.path(`/items/${item.id}/images`), blob)
      }
      return files.length
    },
    { success: (n) => (n === 1 ? 'Picture added' : `${n} pictures added`) },
  )
  return (
    <Card>
      <CardHeader>
        <CardTitle>Pictures</CardTitle>
        <CardDescription>
          The first is the main one, shown on the register and in online menus.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {item.images.length === 0 && !canEdit && (
          <p className="text-sm text-muted-foreground">No pictures.</p>
        )}
        {item.images.length > 0 && (
          <ul className="grid grid-cols-2 gap-3">
            {item.images.map((image, i) => (
              <Picture key={image.id} item={item} image={image} main={i === 0} canEdit={canEdit} />
            ))}
          </ul>
        )}
        {canEdit && (
          <>
            <input
              ref={input}
              type="file"
              accept={IMAGE_TYPES.join(',')}
              multiple
              hidden
              onChange={(e) => {
                const files = [...(e.target.files ?? [])]
                e.target.value = ''
                if (files.length > 0) upload.mutate(files)
              }}
            />
            <Button
              variant="outline"
              disabled={upload.isPending}
              onClick={() => input.current?.click()}
            >
              {upload.isPending ? <Spinner /> : <ImagePlus />} Add pictures
            </Button>
          </>
        )}
      </CardContent>
    </Card>
  )
}
