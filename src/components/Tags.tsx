import { useId, type ReactNode } from 'react'
import { X } from 'lucide-react'
import {
  MAX_TAG_LENGTH,
  MAX_TAGS,
  danceStyle,
  danceStyleGroups,
  splitTags,
  tagKey,
  uniqueTags,
  type DanceStyle,
} from '../../shared/tags'
import '../styles/tag-input.css'

const otherTagDefaults = ['デモ', 'レッスン', '初心者向け', 'お気に入り']

interface TagDraft {
  danceTags: string[]
  other: string
}

export function createTagDraft(tags: readonly string[]): TagDraft {
  return {
    danceTags: tags.filter((tag) => danceStyle(tag)),
    other: tags.filter((tag) => !danceStyle(tag)).join(', '),
  }
}

export function tagDraftValues(draft: TagDraft) {
  return uniqueTags([...draft.danceTags, ...splitTags(draft.other)])
}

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

export function DanceStyleGroups({
  options,
  renderStyle,
}: {
  options?: readonly DanceStyle[]
  renderStyle: (style: DanceStyle) => ReactNode
}) {
  return (
    <div className="dance-style-groups">
      {danceStyleGroups.map(({ label, styles }) => {
        const visible = options
          ? styles.filter((style) => options.includes(style))
          : styles
        if (!visible.length) return null
        return (
          <div key={label} role="group" aria-label={label}>
            <span className="dance-style-group-label" aria-hidden="true">
              {label}
            </span>
            <div className="dance-style-choices">
              {visible.map(renderStyle)}
            </div>
          </div>
        )
      })}
    </div>
  )
}

export function TagInput({
  value,
  onChange,
  suggestions,
  showOtherSuggestions,
  showSelectedOtherTags = true,
}: {
  value: TagDraft
  onChange: (value: TagDraft) => void
  suggestions: readonly string[]
  showOtherSuggestions: boolean
  showSelectedOtherTags?: boolean
}) {
  const id = useId()
  const tags = tagDraftValues(value)
  const keys = new Set(tags.map(tagKey))
  const selectedStyles = new Set(tags.map(danceStyle))
  const otherTags = tags.filter((tag) => !danceStyle(tag))
  const otherSuggestions = showOtherSuggestions
    ? uniqueTags([...suggestions, ...otherTagDefaults])
        .filter((tag) => !danceStyle(tag) && !keys.has(tagKey(tag)))
        .slice(0, 12)
    : []
  function toggleDanceStyle(style: DanceStyle) {
    if (selectedStyles.has(style)) {
      onChange({
        danceTags: value.danceTags.filter((tag) => danceStyle(tag) !== style),
        other: splitTags(value.other)
          .filter((tag) => danceStyle(tag) !== style)
          .join(', '),
      })
    } else {
      onChange({ ...value, danceTags: [...value.danceTags, style] })
    }
  }
  return (
    <div className="tag-input">
      <div role="group" aria-labelledby={`${id}-dance`}>
        <span className="tag-input-heading" id={`${id}-dance`}>
          ダンス種目
        </span>
        <div className="dance-tag-options">
          <DanceStyleGroups
            renderStyle={(style) => {
              const selected = selectedStyles.has(style)
              return (
                <button
                  type="button"
                  key={style}
                  aria-pressed={selected}
                  disabled={!selected && tags.length >= MAX_TAGS}
                  onClick={() => toggleDanceStyle(style)}
                >
                  {style}
                </button>
              )
            }}
          />
        </div>
      </div>
      <label htmlFor={id}>その他のタグ</label>
      <input
        id={id}
        value={value.other}
        onChange={(event) => onChange({ ...value, other: event.target.value })}
        placeholder="例：デモ, 初心者向け"
        maxLength={2000}
        autoComplete="off"
        aria-describedby={`${id}-hint`}
      />
      <p id={`${id}-hint`} className="tag-help">
        カンマ「,」「、」で区切って入力。1つ{MAX_TAG_LENGTH}文字、種目と合わせて
        {MAX_TAGS}個まで。
      </p>
      {showSelectedOtherTags && otherTags.length > 0 && (
        <div className="tag-list">
          {otherTags.map((tag) => (
            <button
              type="button"
              className="tag-chip"
              key={tagKey(tag)}
              aria-label={`タグ「${tag}」を外す`}
              onClick={() =>
                onChange({
                  ...value,
                  other: splitTags(value.other)
                    .filter((item) => tagKey(item) !== tagKey(tag))
                    .join(', '),
                })
              }
            >
              {tag}
              <X size={12} />
            </button>
          ))}
        </div>
      )}
      {otherSuggestions.length > 0 && (
        <div
          className="tag-suggestions other-tag-options"
          role="group"
          aria-label="その他のタグ候補"
        >
          {otherSuggestions.map((tag) => (
            <button
              type="button"
              className="tag-suggestion"
              key={tagKey(tag)}
              disabled={tags.length >= MAX_TAGS}
              onClick={() =>
                onChange({
                  ...value,
                  other: [...splitTags(value.other), tag].join(', '),
                })
              }
            >
              ＋ {tag}
            </button>
          ))}
        </div>
      )}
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
