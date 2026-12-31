import { Button, Divider, Tooltip } from '@heroui/react'
import { IoIosHelpCircle } from 'react-icons/io'

import React from 'react'

interface Props {
  title: React.ReactNode
  help?: string
  actions?: React.ReactNode
  children?: React.ReactNode
  divider?: boolean
  modified?: boolean
}

const SettingItem: React.FC<Props> = (props) => {
  const { title, help, actions, children, divider = false, modified = false } = props

  return (
    <>
      <div className="relative select-text h-[32px] w-full flex justify-between">
        {modified && (
          <span
            aria-hidden="true"
            data-modified-indicator="true"
            className="pointer-events-none absolute -left-2 top-1 bottom-1 w-0.5 rounded-full bg-primary"
          />
        )}
        <div className="h-full flex items-center">
          <h4 className="h-full text-md leading-[32px] whitespace-nowrap">{title}</h4>
          <div>
            {help && (
              <Tooltip
                content={help}
                disableAnimation
                offset={8}
                delay={150}
                closeDelay={100}
                classNames={{
                  base: 'pointer-events-none',
                  content: 'pointer-events-none max-w-xs whitespace-normal break-words'
                }}
              >
                <Button isIconOnly size="sm" variant="light" aria-label={help}>
                  <IoIosHelpCircle className="pointer-events-none text-lg" />
                </Button>
              </Tooltip>
            )}
            {actions}
          </div>
        </div>
        {children}
      </div>
      {divider && <Divider className="my-2" />}
    </>
  )
}

export default SettingItem
