function add(a: number, b: number): number {
  const sum = a + b;
  return sum;
}

const x = add(2, 3);
const y = add(x, 7);
console.log("result:", y);
