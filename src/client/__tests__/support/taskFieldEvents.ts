import { act, type ReactTestInstance } from 'react-test-renderer'

/** Deliver a change to the mounted React field, including when the DOM control is disabled. */
export const fireEvent = {
  change(field: ReactTestInstance, event: { target: { value: string } }) {
    act(() => field.props.onChange(event))
  },
}
