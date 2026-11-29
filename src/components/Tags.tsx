import { useId } from 'react'
import { X } from 'lucide-react'
import {
  MAX_TAG_LENGTH,
  MAX_TAGS,
  splitTags,
  tagKey,
  uniqueTags,
} from '../../shared/tags'

export function TagList({ tags }: { tags: readonly string[] }) {
  if (!tags.length) return null
  return (
    <span className="tag-list">
      {tags.map((tag) => (
        <span className="tag-chip" key={tagKey(tag)}>
          {tag}
        </span>
      ))}
    </span>
  )
}

export function TagInput({
  value,
  onChange,
  suggestions,
}: {
  value: string
  onChange: (value: string) => void
  suggestions: readonly string[]
}) {
  const id = useId()
  const tags = uniqueTags(splitTags(value))
  const keys = new Set(tags.map(tagKey))
  return (
    <div className="tag-input">
      <label htmlFor={id}>タグ</label>
      <input
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder="例：ワルツ, デモ, 初心者向け"
        maxLength={2000}
        autoComplete="off"
        aria-describedby={`${id}-hint`}
      />
      <p id={`${id}-hint`} className="tag-help">
        カンマ「,」「、」で区切って入力。1つ{MAX_TAG_LENGTH}文字・{MAX_TAGS}
        個まで。
      </p>
      <div className="tag-list">
        {tags.map((tag) => (
          <button
            type="button"
            className="tag-chip"
            key={tagKey(tag)}
            aria-label={`タグ「${tag}」を外す`}
            onClick={() =>
              onChange(
                tags.filter((item) => tagKey(item) !== tagKey(tag)).join(', '),
              )
            }
          >
            {tag}
            <X size={12} />
          </button>
        ))}
      </div>
      <div className="tag-suggestions" aria-label="タグ候補">
        {suggestions
          .filter((tag) => !keys.has(tagKey(tag)))
          .slice(0, 12)
          .map((tag) => (
            <button
              type="button"
              className="tag-suggestion"
              key={tagKey(tag)}
              disabled={tags.length >= MAX_TAGS}
              onClick={() => onChange([...tags, tag].join(', '))}
            >
              ＋ {tag}
            </button>
          ))}
      </div>
    </div>
  )
}

export function TagFilter({
  tags,
  selected,
  onChange,
}: {
  tags: readonly string[]
  selected: string[]
  onChange: (tags: string[]) => void
}) {
  const keys = new Set(selected.map(tagKey))
  if (!tags.length && !selected.length) return null
  return (
    <section className="tag-filter" aria-label="タグで絞り込み">
      <label>
        タグで絞り込み
        <select
          aria-label="絞り込みタグを追加"
          value=""
          onChange={(event) => {
            if (event.target.value) onChange([...selected, event.target.value])
          }}
        >
          <option value="">タグを選択</option>
          {tags
            .filter((tag) => !keys.has(tagKey(tag)))
            .map((tag) => (
              <option key={tagKey(tag)} value={tag}>
                {tag}
              </option>
            ))}
        </select>
      </label>
      <div className="tag-list">
        {selected.map((tag) => (
          <button
            type="button"
            className="tag-chip active"
            key={tagKey(tag)}
            aria-label={`絞り込み「${tag}」を解除`}
            onClick={() =>
              onChange(selected.filter((item) => tagKey(item) !== tagKey(tag)))
            }
          >
            {tag}
            <X size={12} />
          </button>
        ))}
      </div>
      {selected.length > 0 && (
        <>
          <button
            type="button"
            className="clear-tags"
            onClick={() => onChange([])}
          >
            絞り込みをクリア
          </button>
          <p className="tag-help">
            選んだタグをすべて含む曲・アルバムを表示。曲の絞り込みにはアルバムのタグも使います。
          </p>
        </>
      )}
    </section>
  )
}
