import { expect, test, vi } from 'vitest'
import AgentBottomNav from './AgentBottomNav'

test('tab clicks never pass the click event to the handler', () => {
  const onNavigateTransact = vi.fn()
  const nav = AgentBottomNav({ onNavigateTransact })
  const button = nav.props.children.find((child) => child.key === 'transact')
  button.props.onClick({ type: 'click' })
  expect(onNavigateTransact).toHaveBeenCalledWith()
})
