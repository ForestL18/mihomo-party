import React from 'react'
import { Accordion, AccordionItem, Card, CardBody } from '@heroui/react'

interface Props {
  title?: string
  children?: React.ReactNode
  className?: string
  modified?: boolean
}

const SettingCard: React.FC<Props> = (props) => {
  const { title, children, className, modified = false } = props
  return !title ? (
    <Card className={`${className} m-2`}>
      <CardBody>{children}</CardBody>
    </Card>
  ) : (
    <Accordion isCompact className={`${className} my-2`} variant="splitted">
      <AccordionItem
        className="data-[open=true]:pb-2"
        hideIndicator
        keepContentMounted
        title={
          modified ? (
            <div className="flex items-center gap-2">
              <span>{title}</span>
              <span className="w-2 h-2 rounded-full bg-primary shrink-0" />
            </div>
          ) : (
            title
          )
        }
      >
        {children}
      </AccordionItem>
    </Accordion>
  )
}

export default SettingCard
