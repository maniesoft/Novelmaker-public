import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import { Trash2 } from 'lucide-react';
import { storyImageUrl } from '@novelmaker/shared';
import { IconButton, cn } from '../components/ui';
import { t } from '../lib/i18n';

/** Atomarer Bildblock: das Bild bleibt im Szenen-Dokument, die Bytes liegen in story_images. */
export function StoryImageView({ node, deleteNode, selected }: NodeViewProps) {
  const id = String(node.attrs.imageId ?? '');
  const alt = String(node.attrs.alt ?? '');
  return (
    <NodeViewWrapper className={cn('story-image-node group/story-image', selected && 'story-image-selected')}>
      <div contentEditable={false} className="relative">
        <img src={storyImageUrl(id)} alt={alt} className="story-image-editor" loading="lazy" />
        <IconButton
          title={t('Delete image')}
          aria-label={t('Delete image')}
          className="story-image-delete absolute top-2 right-2 size-7 bg-white/80 dark:bg-stone-900/80"
          onClick={() => deleteNode()}
        >
          <Trash2 className="size-4" />
        </IconButton>
      </div>
    </NodeViewWrapper>
  );
}
