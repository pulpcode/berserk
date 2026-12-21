import type {Page} from '@playwright/test';

// Evaluation only. No reference, selector or expected answer is sent to Pi.
const colors = (p:Page) => p.locator('input[type=hidden][name=color]').first();
const products = (p:Page) => p.locator('.product-item .product-name');
export const holdouts = [
  {
    name:'color',url:'https://react-select.com/home',ready:'#react-select-3-input',
    prompt:'请操作当前页面，在 Welcome 的 Single 单选示例中搜索并选择 Purple（当前是 Ocean）。只修改这一项，不改多选和其他示例。核对并告诉我最终颜色。',
    initial:async(p:Page)=>await colors(p).inputValue()==='ocean',
    check:async(p:Page)=>await colors(p).inputValue()==='purple' &&
      await p.locator('#react-select-3-input').evaluate(el=>el.parentElement?.parentElement?.innerText.trim()==='Purple'),
    words:async()=>['Purple'],
  },
  {
    name:'more',url:'https://www.scrapingcourse.com/button-click',ready:'#load-more-btn',
    prompt:'请操作当前商品列表，滚动到 Load more，加载下一批商品一次。等待列表更新后用 browser_read 核对，报告加载前后的商品数量及新增第一件商品的完整英文名称。不要打开商品详情。',
    initial:async(p:Page)=>await products(p).count()===12,
    check:async(p:Page)=>await products(p).count()>12,
    words:async(p:Page)=>['12',String(await products(p).count()),(await products(p).nth(12).innerText()).trim()],
  },
  {
    name:'textbox',url:'https://demoqa.com/text-box',ready:'#userName',
    prompt:'请在当前 Text Box 表单把 Full Name 填为 Axon Trial，把 Current Address 填为 River Road 217。其他字段留空，不要提交。核对后报告这两个字段的最终内容。',
    initial:async(p:Page)=>await p.locator('#userName').inputValue()==='' && await p.locator('#currentAddress').inputValue()==='',
    check:async(p:Page)=>await p.locator('#userName').inputValue()==='Axon Trial' &&
      await p.locator('#currentAddress').inputValue()==='River Road 217' &&
      !await p.locator('#userEmail').inputValue() && !await p.locator('#permanentAddress').inputValue() && !await p.locator('#output #name').count(),
    words:async()=>['Axon Trial','River Road 217'],
  },
];
