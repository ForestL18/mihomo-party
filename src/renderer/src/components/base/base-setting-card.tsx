import React, { useId, useState } from 'react'
import { Card, CardBody } from '@heroui/react'
import { IoChevronBack } from 'react-icons/io5'

interface Props {
  title?: string
  children?: React.ReactNode
  className?: string
  modified?: boolean
}

const SettingCard: React.FC<Props> = (props) => {
  const { title, children, className, modified = false } = props
  const [isOpen, setIsOpen] = useState(false)
  const contentId = useId()
  const cardClass = className ? `${className} m-2` : 'm-2'

  if (!title) {
    return (
      <Card className={cardClass}>
        <CardBody>{children}</CardBody>
      </Card>
    )
  }

  return (
    <Card className={cardClass}>
      <button
        type="button"
        aria-expanded={isOpen}
        aria-controls={contentId}
        onClick={() => setIsOpen((prev) => !prev)}
        className="flex w-full items-center justify-between px-3 py-2.5 text-left text-medium text-foreground outline-none transition-colors hover:bg-content2/50"
      >
        <span className="flex items-center gap-2">
          <span>{title}</span>
          {modified && <span className="w-2 h-2 rounded-full bg-primary shrink-0" />}
        </span>
        <IoChevronBack
          aria-hidden="true"
          className={`text-default-400 text-medium shrink-0 transition-transform duration-200 ease-out ${
            isOpen ? '-rotate-90' : 'rotate-0'
          }`}
        />
      </button>
      <div
        id={contentId}
        role="region"
        aria-hidden={!isOpen}
        className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out ${
          isOpen ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
        }`}
      >
        <div className="overflow-hidden min-h-0">
          <div className="px-3 pt-1 pb-3" inert={!isOpen}>
            {children}
          </div>
        </div>
      </div>
    </Card>
  )
}

export default SettingCard
