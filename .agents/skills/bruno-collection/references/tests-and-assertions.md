# Tests & Assertions

## Assertions (Declarative)

Compact validation — no JavaScript needed. Each line: `path: operator value`

```bru
assert {
  res.status: eq 200
  res.body.success: eq true
  res.body.data.length: gt 0
  res.body.id: isDefined
  res.body.name: isString
  res.body.count: isNumber
  res.body.items: isArray
  res.responseTime: lt 500
}
```

### Operators

| Operator | Meaning |
|----------|---------|
| `eq` / `neq` | equals / not equals |
| `gt` / `gte` | greater than (or equal) |
| `lt` / `lte` | less than (or equal) |
| `in` | value is in array |
| `contains` | string/array contains value |
| `matches` | regex match |
| `isDefined` / `isUndefined` | existence check |
| `isNull` | null check |
| `isString` / `isNumber` / `isBoolean` | type checks |
| `isArray` / `isJson` | type checks |

---

## JavaScript Tests

Full test blocks using Chai-style expect assertions.

```bru
tests {
  test("status is 200", function() {
    expect(res.status).to.equal(200);
  });
  
  test("response has data array", function() {
    expect(res.body).to.have.property('data');
    expect(res.body.data).to.be.an('array');
    expect(res.body.data.length).to.be.greaterThan(0);
  });
  
  test("user has required fields", function() {
    const user = res.body.data[0];
    expect(user).to.have.property('id');
    expect(user).to.have.property('email');
    expect(user.email).to.include('@');
  });
  
  test("response time acceptable", function() {
    expect(res.responseTime).to.be.below(2000);
  });
}
```

### Common Chai Assertions

```javascript
expect(value).to.equal(expected)
expect(value).to.not.equal(unexpected)
expect(value).to.be.a('string')        // 'number', 'object', 'array', 'boolean'
expect(value).to.be.an('array')
expect(obj).to.have.property('key')
expect(arr).to.have.lengthOf(3)
expect(num).to.be.above(0)
expect(num).to.be.below(100)
expect(str).to.include('substring')
expect(value).to.be.null
expect(value).to.be.undefined
expect(value).to.be.true
```
