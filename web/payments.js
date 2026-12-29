export function parseEther(input) {
  const text=typeof input==='string'?input.trim():''
  if(!/^(?:0|[1-9][0-9]{0,59})(?:\.[0-9]{1,18})?$/.test(text))
    throw new Error('Use a decimal ETH amount with up to 18 digits after the decimal point.')
  const [whole,fraction='']=text.split('.')
  const value=BigInt(whole+fraction.padEnd(18,'0'))
  if(!value || value>=2n**256n) throw new Error('Enter a positive ETH amount within range.')
  return value
}

export function paymentInput(from,recipient,amount) {
  const to=recipient.trim()
  if(!/^0x[0-9a-fA-F]{40}$/.test(to)) throw new Error('Enter a full 0x address with 40 hexadecimal characters.')
  if(/^0x0{40}$/.test(to)) throw new Error('The zero address cannot receive this transfer.')
  if(to.toLowerCase()===from.toLowerCase()) throw new Error('Enter a recipient different from the sender.')
  return {from,to,value:parseEther(amount)}
}

export function practicePayment(from,recipient,amount,balance) {
  const entry=paymentInput(from,recipient,amount)
  if(entry.value>BigInt(balance)) throw new Error('This amount exceeds the simulated balance.')
  return Object.freeze({...entry,fee:0n,maximum:0n,practice:true})
}
