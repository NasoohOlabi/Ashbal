import { MoveHorizontal, Pointer } from 'lucide-react'
import { useEffect, useRef, useId, useState, type CSSProperties } from 'react'
import { useLanguage } from '../useLanguage'
import type { HomeworkTask } from './api'
import { TaskGuidance } from './TaskGuidance'

type RatingTask = Extract<HomeworkTask, { type: 'rating' }>

export function KindnessRating({
  task,
  value,
  disabled,
  change,
}: {
  task: RatingTask
  value?: number
  disabled: boolean
  change: (value: number) => void
}) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const id = useId()
  const [played, setPlayed] = useState(0)
  const [dragging, setDragging] = useState(false)
  const preview = value === undefined && !dragging
  const number = new Intl.NumberFormat(language)
  const shown = value === undefined ? '—' : number.format(value)
  const friendly = task.feedback != null
  const high = friendly && (value ?? 0) >= 8
  const percent = (((value ?? task.min) - task.min) * 100) / (task.max - task.min)
  const inputLabel =
    task.id === 'kindness'
      ? ar
        ? 'كيف كان التعامل مع الوالدين اليوم؟'
        : 'How did you treat your parents today?'
      : task.label[language]
  function update(next: number, animate: boolean) {
    if (animate) setPlayed((previous) => previous + 1)
    if (next !== value) change(next)
  }
  return (
    <div className="homework-rating">
      <div className="homework-rating-heading">
        <strong className="homework-question-heading">
          {task.label[language]}
          <TaskGuidance task={task} />
        </strong>
        <bdi>
          {shown} / {number.format(task.max)}
        </bdi>
      </div>
      <p id={id}>{inputLabel}</p>
      <div
        className="homework-rating-run"
        data-unset={preview}
        data-dragging={dragging}
        style={{ '--rating-percent': `${percent}%` } as CSSProperties}
      >
        <div className="homework-rating-rail" aria-hidden="true">
          <div className="homework-rating-fill" />
          <div className="homework-rating-stops">
            {Array.from(
              { length: Math.min(20, (task.max - task.min) / task.step + 1) },
              (_, index) => (
                <i key={index} />
              ),
            )}
          </div>
          {preview && !disabled && <RatingHint friendly={friendly} ar={ar} />}
          {friendly && !preview && (
            <div className="homework-rating-position">
              <div
                className="homework-star-character"
                key={played}
                data-play={played > 0 && !dragging}
                data-high={high}
                data-low={(value ?? task.min) <= 2}
              >
                <KindnessStar value={value ?? task.min} />
                {high &&
                  Array.from({ length: 6 }, (_, index) => (
                    <span
                      className="homework-sparkle"
                      key={index}
                      style={
                        {
                          '--star-angle': `${index * 45 + 40}deg`,
                          '--star-delay': `${index * 17}ms`,
                          color: ['#ffb420', '#30bc90', '#ff864b'][index % 3],
                        } as CSSProperties
                      }
                    >
                      ✦
                    </span>
                  ))}
              </div>
            </div>
          )}
        </div>
        <input
          type="range"
          dir={ar ? 'rtl' : 'ltr'}
          aria-labelledby={id}
          aria-valuetext={
            value === undefined
              ? ar
                ? 'لم يُحدّد'
                : 'Not set'
              : `${shown} / ${number.format(task.max)}`
          }
          min={task.min}
          max={task.max}
          step={task.step}
          value={value ?? task.min}
          disabled={disabled}
          onPointerDown={() => setDragging(true)}
          onPointerCancel={() => setDragging(false)}
          onPointerUp={(event) => {
            setDragging(false)
            update(Number(event.currentTarget.value), true)
          }}
          onChange={(event) => update(Number(event.currentTarget.value), !dragging)}
          onKeyDown={(event) => {
            let next: number
            switch (event.key) {
              case 'Home':
                next = task.min
                break
              case 'End':
                next = task.max
                break
              case 'ArrowLeft':
                next = (value ?? task.min) + (ar ? task.step : -task.step)
                break
              case 'ArrowRight':
                next = (value ?? task.min) + (ar ? -task.step : task.step)
                break
              case 'ArrowUp':
                next = (value ?? task.min) + task.step
                break
              case 'ArrowDown':
                next = (value ?? task.min) - task.step
                break
              default:
                return
            }
            event.preventDefault()
            update(Math.max(task.min, Math.min(task.max, next)), true)
          }}
        />
      </div>
      <div className="homework-rating-anchors">
        <span>{task.lowLabel[language]}</span>
        <span>{task.highLabel[language]}</span>
      </div>
    </div>
  )
}
function RatingHint({ friendly, ar }: { friendly: boolean; ar: boolean }) {
  const hint = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = hint.current
    if (!element || !window.IntersectionObserver) return
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        element.dataset.play = 'true'
        observer.disconnect()
      }
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  return (
    <div className="homework-rating-hint" ref={hint}>
      {friendly && <KindnessStar value={1} />}
      <span>{ar ? 'اسحب أو اضغط للتقييم' : 'Slide or tap to rate'}</span>
      {friendly && <KindnessStar value={10} />}
      <div className="homework-rating-grip">
        <MoveHorizontal size={20} />
        <Pointer className="homework-rating-hand" size={23} />
      </div>
    </div>
  )
}

function KindnessStar({ value }: { value: number }) {
  const gradient = useId()
  const low = value <= 2
  const imp = value === 1
  const beam = value === 10
  const joy = value >= 8
  const ink = '#49213a'
  const silhouette =
    'M44 9Q52 -3 60 9L72 29L93 32Q107 34 97 46L81 62L85 84Q87 98 74 92L52 81L30 92Q17 98 19 84L23 62L7 46Q-3 34 11 32L32 29Z'
  return (
    <svg viewBox="0 0 104 100" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id={gradient} x2="0.12" y2="1">
          <stop stopColor={low ? '#ff9864' : value < 5 ? '#ffbb57' : '#ffe66e'} />
          <stop offset="1" stopColor={low ? '#ff6847' : '#ffb425'} />
        </linearGradient>
      </defs>
      <ellipse cx="52" cy="94" rx="25" ry="4" fill="#955524" opacity=".12" />
      <g className="homework-star-body">
        <g transform={`rotate(${imp ? -10 : low ? -5 : beam ? 6 : 0} 52 50)`}>
          <path d={silhouette} fill={low ? '#cc462a' : '#e99016'} />
          <path d={silhouette} transform="translate(0,-3)" fill={`url(#${gradient})`} />
          <path
            d="M39 26l9-15q3-5 7-2M12 37l11-2"
            stroke="#fff4ba"
            strokeWidth="4"
            strokeLinecap="round"
            opacity=".75"
          />
          <g fill="#ff6780" opacity={beam ? 0.94 : low ? 0.43 : 0.67}>
            {[29, 75].map((x) => (
              <ellipse key={x} cx={x} cy="59" rx={beam ? 9 : 6} ry="4.4" />
            ))}
          </g>
          <g className="homework-star-eyes">
            {beam ? (
              <path
                d="M32 52q6-14 13-1M59 51q7-13 13 1"
                stroke={ink}
                strokeWidth="4.3"
                strokeLinecap="round"
              />
            ) : low ? (
              <>
                <path
                  d="M30 43Q38 46 46 49C45 60 29 57 30 43M59 49L74 43Q75 57 64 56Q59 55 59 49"
                  fill="white"
                />
                <g fill={ink}>
                  <ellipse cx="41" cy="51" rx="4" ry="5" />
                  <ellipse cx="69" cy="50" rx="4" ry="5" />
                </g>
                <path
                  d="M28 40l18 8m12 0 17-11"
                  stroke={ink}
                  strokeWidth="4.6"
                  strokeLinecap="round"
                />
                <g fill="white">
                  <circle cx="40" cy="50" r="1.2" />
                  <circle cx="68" cy="48" r="1.2" />
                </g>
              </>
            ) : (
              <>
                {[38, 66].map((x) => (
                  <g key={x}>
                    <ellipse cx={x} cy="49" rx={joy ? 5.8 : 4.7} ry={joy ? 7 : 5.7} fill={ink} />
                    <circle cx={x - 1.6} cy="46.4" r="1.9" fill="white" />
                    {joy && <circle cx={x + 2.2} cy="51" r="1" fill="white" />}
                  </g>
                ))}
                {value <= 4 && (
                  <path
                    d="M30 39l11 1m19 0q7-5 12-2"
                    stroke={ink}
                    strokeLinecap="round"
                    strokeWidth="3"
                  />
                )}
              </>
            )}
          </g>
          {low ? (
            <>
              <path d="M37 61Q52 65 67 56C65 71 47 76 37 61Z" fill={ink} />
              <path d="M40 62l6 1-3 4z" fill="white" />
              <path
                className="homework-star-tongue"
                d={`M51 68q5-7 12-5q7 ${imp ? 13 : 8}-2 ${imp ? 13 : 9}q-6 1-10-8`}
                fill="#f84270"
              />
            </>
          ) : joy ? (
            <>
              <path
                d={`M38 59Q51 62 66 59C65 ${beam ? 82 : 76} 39 ${beam ? 82 : 76} 38 59Z`}
                fill={ink}
              />
              <path
                d={`M43 ${beam ? 71 : 68}Q51 ${beam ? 62 : 61} 61 ${beam ? 71 : 68}Q52 ${beam ? 81 : 76} 43 ${beam ? 71 : 68}`}
                fill="#ff6382"
              />
              <path d="M42 60q9 2 20 0l-2 3H44Z" fill="white" />
            </>
          ) : (
            <path
              d={`M42 60Q50 ${value === 3 ? 55 : value === 4 ? 59 : 60 + 3 * (value - 4)} 62 ${value === 4 ? 57 : 60}`}
              stroke={ink}
              strokeWidth="3.5"
              strokeLinecap="round"
            />
          )}
        </g>
      </g>
    </svg>
  )
}
