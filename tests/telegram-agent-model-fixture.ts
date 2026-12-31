export function toolTurn(name: string, args: object) {
  return {
    role: 'assistant',
    content: null,
    tool_calls: [
      { id: `call-${name}`, type: 'function', function: { name, arguments: JSON.stringify(args) } },
    ],
  }
}
