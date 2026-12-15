// node:test 跑 `.ts` 时的模块解析钩子：Node 原生类型擦除要求显式扩展名，
// 而 `src/core/*.ts` 里沿用打包器习惯写的是 `./client` 这类无扩展名导入。
// 本钩子只补解析，不改任何模块行为；仅在测试进程里生效。
export async function resolve(specifier, context, next) {
  try {
    return await next(specifier, context)
  } catch (error) {
    if (
      (specifier.startsWith('./') || specifier.startsWith('../')) &&
      !/\.[cm]?[jt]s$/.test(specifier)
    ) {
      try {
        return await next(`${specifier}.ts`, context)
      } catch {
        try {
          return await next(`${specifier}.tsx`, context)
        } catch {
          // fallthrough
        }
      }
    }
    throw error
  }
}
