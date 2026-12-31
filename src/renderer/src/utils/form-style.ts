export const MODIFIED_INDICATOR_CLASS =
  "relative before:content-[''] before:pointer-events-none before:absolute before:-left-2 before:top-1 before:bottom-1 before:w-0.5 before:rounded-full before:bg-primary"

export const INVALID_INPUT_CLASSNAMES = {
  inputWrapper:
    'ring-1 ring-inset ring-warning/75 data-[hover=true]:ring-warning group-data-[focus=true]:ring-2 group-data-[focus=true]:ring-warning'
}

export function invalidInputProps(invalid: boolean): {
  'aria-invalid'?: true
  classNames?: typeof INVALID_INPUT_CLASSNAMES
} {
  return invalid ? { 'aria-invalid': true, classNames: INVALID_INPUT_CLASSNAMES } : {}
}
