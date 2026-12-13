import { useId, useState, type ReactNode } from 'react'
import { ChevronDown, X } from 'lucide-react'
import {
  MAX_TAG_LENGTH,
  MAX_TAGS,
  TAG_SEPARATOR,
  danceStyle,
  danceStyleGroups,
  otherTrackTags,
  splitTags,
  tagKey,
  trackDanceStyles,
  uniqueTags,
  type DanceStyle,
} from '../../shared/tags'
import '../styles/tag-input.css'

const otherTagDefaults = ['デモ', 'レッスン', '初心者向け', 'お気に入り']

function tagSearchKey(tag: string) {
  return tagKey(tag).replace(/[ァ-ヶ]/gu, (kana) =>
    String.fromCharCode(kana.charCodeAt(0) - 0x60),
  )
}

function tagIndexAtCaret(input: HTMLInputElement) {
  return (
    input.value
      .slice(0, input.selectionStart ?? input.value.length)
      .split(TAG_SEPARATOR).length - 1
  )
}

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

function TagEditorSection({
  title,
  values,
  name,
  children,
}: {
  title: string
  values: readonly string[]
  name: string
  children: ReactNode
}) {
  return (
    <details className="tag-editor-section" name={name}>
      <summary>
        <span>{title}</span>
        <span className="tag-editor-summary">
          {values.length ? values.join('、') : '未登録'}
        </span>
        <ChevronDown size={16} aria-hidden="true" />
      </summary>
      <div className="tag-editor-content">{children}</div>
    </details>
  )
}

export function TagInput({
  value,
  onChange,
  suggestions,
  showOtherSuggestions,
  showSelectedOtherTags = true,
  collapsible = false,
}: {
  value: TagDraft
  onChange: (value: TagDraft) => void
  suggestions: readonly string[]
  showOtherSuggestions: boolean
  showSelectedOtherTags?: boolean
  collapsible?: boolean
}) {
  const id = useId()
  const [editingTagIndex, setEditingTagIndex] = useState<number | null>(null)
  const tags = tagDraftValues(value)
  const keys = new Set(tags.map(tagKey))
  const styles = trackDanceStyles(tags)
  const selectedStyles = new Set(styles)
  const tagTokens = value.other.split(TAG_SEPARATOR)
  const editingTag =
    editingTagIndex === null ? '' : (tagTokens[editingTagIndex] ?? '')
  const query = tagSearchKey(editingTag)
  const replacementIndex = query ? editingTagIndex : null
  const knownTags = showOtherSuggestions
    ? uniqueTags([...suggestions, ...otherTagDefaults]).filter(
        (tag) => !danceStyle(tag),
      )
    : []
  const otherSuggestions = knownTags
    .filter(
      (tag) => !keys.has(tagKey(tag)) && tagSearchKey(tag).startsWith(query),
    )
    .slice(0, 12)
  const tagsBeforeSuggestion =
    replacementIndex === null
      ? tags
      : tagDraftValues({
          ...value,
          other: tagTokens
            .filter((_, index) => index !== replacementIndex)
            .join(', '),
        })
  const hasIncompleteSuggestion =
    replacementIndex !== null &&
    otherSuggestions.length > 0 &&
    !knownTags.some((tag) => tagKey(tag) === tagKey(editingTag))
  const otherTags = otherTrackTags(tags)
  const visibleTags = hasIncompleteSuggestion
    ? otherTrackTags(tagsBeforeSuggestion)
    : otherTags

  function addTagSuggestion(tag: string) {
    const next = [...tagTokens]
    if (replacementIndex === null) next.push(tag)
    else next[replacementIndex] = tag
    setEditingTagIndex(null)
    onChange({ ...value, other: splitTags(next.join(', ')).join(', ') })
  }

  function toggleDanceStyle(style: DanceStyle) {
    if (selectedStyles.has(style)) {
      setEditingTagIndex(null)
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
  const danceOptions = (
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
  )
  const suggestionButtons = otherSuggestions.length > 0 && (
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
          disabled={tagsBeforeSuggestion.length >= MAX_TAGS}
          onClick={() => addTagSuggestion(tag)}
        >
          ＋ {tag}
        </button>
      ))}
    </div>
  )
  const otherTagFields = (
    <>
      {!collapsible && <label htmlFor={id}>その他のタグ</label>}
      <input
        id={id}
        aria-label={collapsible ? 'その他のタグ' : undefined}
        value={value.other}
        onChange={(event) => {
          const input = event.currentTarget
          setEditingTagIndex(tagIndexAtCaret(input))
          onChange({ ...value, other: input.value })
        }}
        onSelect={(event) => {
          if (editingTagIndex !== null)
            setEditingTagIndex(tagIndexAtCaret(event.currentTarget))
        }}
        placeholder="例：デモ, 初心者向け"
        maxLength={2000}
        autoComplete="off"
        aria-describedby={`${id}-hint`}
      />
      {query && suggestionButtons}
      <p id={`${id}-hint`} className="tag-help">
        カンマ「,」「、」で区切って入力。1つ{MAX_TAG_LENGTH}文字、種目と合わせて
        {MAX_TAGS}個まで。
      </p>
      {showSelectedOtherTags && visibleTags.length > 0 && (
        <div className="tag-list">
          {visibleTags.map((tag) => (
            <button
              type="button"
              className="tag-chip"
              key={tagKey(tag)}
              aria-label={`タグ「${tag}」を外す`}
              onClick={() => {
                setEditingTagIndex(null)
                onChange({
                  ...value,
                  other: splitTags(value.other)
                    .filter((item) => tagKey(item) !== tagKey(tag))
                    .join(', '),
                })
              }}
            >
              {tag}
              <X size={12} />
            </button>
          ))}
        </div>
      )}
      {!query && suggestionButtons}
    </>
  )
  return (
    <div className={`tag-input${collapsible ? '' : ' tag-input-sections'}`}>
      {collapsible ? (
        <>
          <TagEditorSection title="ダンス種目" values={styles} name={id}>
            {danceOptions}
          </TagEditorSection>
          <TagEditorSection title="その他のタグ" values={otherTags} name={id}>
            {otherTagFields}
          </TagEditorSection>
        </>
      ) : (
        <>
          <div
            className="tag-input-section"
            role="group"
            aria-labelledby={`${id}-dance`}
          >
            <span className="tag-input-heading" id={`${id}-dance`}>
              ダンス種目
            </span>
            {danceOptions}
          </div>
          <div
            className="tag-input-section tag-input-other"
            role="group"
            aria-label="その他のタグの編集"
          >
            {otherTagFields}
          </div>
        </>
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
  const categories = [
    {
      label: 'ダンス種目',
      addLabel: '絞り込み種目を追加',
      placeholder: '種目を選択',
      groups: danceStyleGroups
        .map(({ label, styles }) => ({
          label,
          tags: tags.filter((tag) => {
            const style = danceStyle(tag)
            return style !== undefined && styles.includes(style)
          }),
        }))
        .filter((group) => group.tags.length),
      selected: selected.filter(danceStyle),
    },
    {
      label: 'その他のタグ',
      addLabel: '絞り込みタグを追加',
      placeholder: 'タグを選択',
      groups: [{ label: null, tags: otherTrackTags(tags) }].filter(
        (group) => group.tags.length,
      ),
      selected: otherTrackTags(selected),
    },
  ]
  return (
    <section className="tag-filter" aria-label="種目・タグで絞り込み">
      <div className="tag-filter-groups">
        {categories
          .filter(
            (category) => category.groups.length || category.selected.length,
          )
          .map((category) => {
            const groups = category.groups
              .map((group) => ({
                ...group,
                tags: group.tags.filter((tag) => !keys.has(tagKey(tag))),
              }))
              .filter((group) => group.tags.length)
            return (
              <div
                key={category.label}
                role="group"
                aria-label={category.label}
              >
                <div className="tag-filter-control">
                  <span>{category.label}</span>
                  {category.groups.length > 0 && (
                    <select
                      aria-label={category.addLabel}
                      value=""
                      disabled={!groups.length}
                      onChange={(event) => {
                        if (event.target.value)
                          onChange([...selected, event.target.value])
                      }}
                    >
                      <option value="">{category.placeholder}</option>
                      {groups.map(({ label, tags }) => {
                        const options = tags.map((tag) => (
                          <option key={tagKey(tag)} value={tag}>
                            {tag}
                          </option>
                        ))
                        return label ? (
                          <optgroup key={label} label={label}>
                            {options}
                          </optgroup>
                        ) : (
                          options
                        )
                      })}
                    </select>
                  )}
                </div>
                {category.selected.length > 0 && (
                  <div className="tag-list">
                    {category.selected.map((tag) => (
                      <button
                        type="button"
                        className="tag-chip active"
                        key={tagKey(tag)}
                        aria-label={`絞り込み「${tag}」を解除`}
                        onClick={() =>
                          onChange(
                            selected.filter(
                              (item) => tagKey(item) !== tagKey(tag),
                            ),
                          )
                        }
                      >
                        {tag}
                        <X size={12} />
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )
          })}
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
            選んだ種目・タグをすべて含む曲・アルバムを表示します。
          </p>
        </>
      )}
    </section>
  )
}
