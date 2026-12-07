# -*- coding: utf-8 -*-
import ast
import collections
import json
import re
from fractions import Fraction
from math import gcd, isqrt, lcm
from operator import add, mul, sub, truediv
from pathlib import Path


def scalar(text):
    """Return an exact number and its pi factor for simple answer values."""
    text = text.strip().strip('$').replace(' ', '').replace('−', '-').replace('{,}', ',')
    pi = text.endswith(r'\pi')
    if pi:
        text = text[:-3] or '1'
    fraction = re.fullmatch(r'([+-]?)\\(?:dfrac|tfrac|frac)(?:\{(-?\d+)\}|(\d))(?:\{(-?\d+)\}|(\d))', text)
    if fraction:
        sign, n1, n2, d1, d2 = fraction.groups()
        denominator = int(d1 or d2)
        if denominator == 0:
            return None
        return (Fraction(int(n1 or n2), denominator) * (-1 if sign == '-' else 1), pi)
    decimal = re.fullmatch(r'([+-]?\d+(?:[.,]\d+)?)(\\?%)?', text)
    if decimal:
        return (Fraction(decimal[1].replace(',', '.')) / (100 if decimal[2] else 1), pi)
    return None


ARITHMETIC_OPS = {ast.Add: add, ast.Sub: sub, ast.Mult: mul, ast.Div: truediv}


def exact_arithmetic(tex):
    """Evaluate only the supported numeric syntax without evaluating Python code."""
    text = tex.replace(r'\left', '').replace(r'\right', '').replace('−', '-')
    text = re.sub(r'\\(?:dfrac|tfrac|frac)\{(-?\d+)\}\{(-?\d+)\}', r'(\1/\2)', text)
    text = re.sub(r'\\(?:dfrac|tfrac|frac)(\d)(\d)', r'(\1/\2)', text)

    def perfect_square(match):
        n = int(match[1])
        root = isqrt(n)
        return str(root) if root * root == n else match[0]

    text = re.sub(r'\\sqrt\{(\d+)\}', perfect_square, text)
    text = text.replace(r'\cdot', '*').replace(r'\times', '*').replace(':', '/')
    text = text.replace(',', '.').replace('^', '**').replace('{', '(').replace('}', ')').strip()
    if not re.fullmatch(r'[\d.()+*/\-\s]+', text):
        return None

    def walk(node):
        if isinstance(node, ast.Constant) and type(node.value) in (int, float):
            return Fraction(ast.get_source_segment(text, node))
        if isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.UAdd, ast.USub)):
            return walk(node.operand) * (-1 if isinstance(node.op, ast.USub) else 1)
        if isinstance(node, ast.BinOp):
            a, b = walk(node.left), walk(node.right)
            if isinstance(node.op, ast.Pow) and b.denominator == 1 and abs(b) <= 16:
                return a ** int(b)
            if type(node.op) in ARITHMETIC_OPS:
                return ARITHMETIC_OPS[type(node.op)](a, b)
        raise ValueError('unsupported arithmetic expression')

    try:
        return walk(ast.parse(text, mode='eval').body)
    except (SyntaxError, ValueError, ZeroDivisionError):
        return None


def round_to(value, step):
    rounded = ((abs(value) / step + Fraction(1, 2)) // 1) * step
    return -rounded if value < 0 else rounded


FORMULAS = (
    ('Chia ', 'số dư', 2, lambda a, b: a % b, False),
    ('Giá trị tuyệt đối của ', '', 1, abs, False),
    ('Số đối của ', '', 1, lambda a: -a, False),
    ('Làm tròn số ', 'đến hàng chục được', 1, lambda a: round_to(a, 10), False),
    ('Làm tròn ', 'đến hàng trăm được', 1, lambda a: round_to(a, 100), False),
    ('Làm tròn ', 'đến hàng phần mười được', 1, lambda a: round_to(a, Fraction(1, 10)), False),
    ('Hình chữ nhật có chiều dài ', 'Chu vi bằng', 2, lambda a, b: 2 * (a + b), False),
    ('Hình chữ nhật có chiều dài ', 'Diện tích bằng', 2, lambda a, b: a * b, False),
    ('Hình vuông cạnh ', 'có diện tích', 1, lambda a: a**2, False),
    ('Tam giác có đáy ', 'Diện tích bằng', 2, lambda a, b: a * b / 2, False),
    ('Tam giác có hai góc ', 'Góc còn lại bằng', 2, lambda a, b: 180 - a - b, False),
    ('Hình lập phương cạnh ', 'có thể tích bằng', 1, lambda a: a**3, False),
    ('Hình hộp chữ nhật có ba kích thước ', 'Thể tích bằng', 3, lambda a, b, c: a * b * c, False),
    ('Hình hộp chữ nhật có kích thước ', 'Diện tích toàn phần bằng', 3, lambda a, b, c: 2 * (a*b + b*c + c*a), False),
    ('Lăng trụ đứng có diện tích đáy ', 'Thể tích bằng', 2, lambda s, h: s * h, False),
    ('Lăng trụ đứng tam giác có đáy là tam giác ', 'Thể tích bằng', 3, lambda a, b, h: a * b * h / 2, False),
    ('Hình chóp tứ giác đều có đáy là hình vuông cạnh ', 'Thể tích bằng', 2, lambda a, h: a**2 * h / 3, False),
    ('Một hộp có ', 'Xác suất chọn bi đỏ là', 2, lambda a, b: a / (a + b), False),
    ('Tung thử một vật ', 'Xác suất thực nghiệm của A là', 2, lambda n, k: k / n, False),
    ('Trong ', 'Xác suất thực nghiệm bằng', 2, lambda n, k: k / n, False),
    ('Chu vi đường tròn bán kính ', '', 1, lambda r: 2 * r, True),
    ('Diện tích hình tròn bán kính ', '', 1, lambda r: r**2, True),
    ('Độ dài cung ', 'đường tròn bán kính', 2, lambda a, r: a * r / 180, True),
    ('Diện tích quạt tròn góc ', 'bán kính', 2, lambda a, r: a * r**2 / 360, True),
    ('Thể tích hình trụ bán kính ', '', 2, lambda r, h: r**2 * h, True),
    ('Diện tích xung quanh hình trụ bán kính ', '', 2, lambda r, h: 2 * r * h, True),
    ('Thể tích hình nón bán kính ', '', 2, lambda r, h: r**2 * h / 3, True),
    ('Diện tích mặt cầu bán kính ', '', 1, lambda r: 4 * r**2, True),
    ('Thể tích khối cầu bán kính ', '', 1, lambda r: 4 * r**3 / 3, True),
)


def mathematical_choices(question, options):
    prompt = question['prompt']
    tex = re.findall(r'\$([^$]+)\$', prompt)
    if calculation := re.fullmatch(r'(?:Tính )?\$([^$]+)\$(?:\.| bằng)', prompt):
        expected = exact_arithmetic(calculation[1])
        if expected is not None:
            all_values = [o or (exact_arithmetic(raw['content'].strip('$')), False)
                          for o, raw in zip(options, question['options'])]
            return [i for i, v in enumerate(all_values) if v == (expected, False)]
    numbers = [scalar(t.removesuffix(r'^\circ')) for t in tex]
    if numbers and all(v is not None and not v[1] for v in numbers):
        values = [v[0] for v in numbers]
        if len(values) == 1 and (re.fullmatch(r'Số \$[^$]+\$ chia hết cho số nào sau đây\?', prompt)
                                 or prompt.endswith('chắc chắn chia hết cho')):
            return [i for i, v in enumerate(options) if v and not v[1] and v[0] and values[0] % v[0] == 0]
        if len(values) == 1 and prompt.startswith('Số nào sau đây chia hết cho '):
            return [i for i, v in enumerate(options) if v and not v[1] and v[0] % values[0] == 0]
        if len(values) == 2 and prompt.startswith('Số nào lớn hơn'):
            return [i for i, v in enumerate(options) if v == (max(values), False)]
        for prefix, phrase, count, formula, pi in FORMULAS:
            if len(values) == count and prompt.startswith(prefix) and phrase in prompt:
                return [i for i, v in enumerate(options) if v == (formula(*values), pi)]

    if pair := re.fullmatch(r'(ƯCLN|BCNN)\$\((\d+),(\d+)\)\$ bằng', prompt):
        result = (gcd if pair[1] == 'ƯCLN' else lcm)(int(pair[2]), int(pair[3]))
        return [i for i, v in enumerate(options) if v == (result, False)]

    if (prompt.startswith('Giải ') or prompt.startswith('Tập nghiệm của phương trình ')) and len(tex) == 1:
        equation = tex[0].replace(' ', '')
        if roots := re.fullmatch(r'\(x([+-]\d+)\)\(x([+-]\d+)\)=0', equation):
            expected = {-int(roots[1]), -int(roots[2])}
            return [i for i, o in enumerate(question['options'])
                    if re.fullmatch(r'\$\\\{-?\d+(?:;\s*-?\d+)*\\\}\$', o['content'])
                    and {int(s) for s in re.findall(r'-?\d+', o['content'])} == expected]
        result = None
        if grouped := re.fullmatch(r'(-?\d+)\(x([+-]\d+)\)=(-?\d+)', equation):
            result = Fraction(grouped[3]) / int(grouped[1]) - int(grouped[2])
        elif linear := re.fullmatch(r'(-?\d+)x(?:\+(?:\((-?\d+)\)|(\d+))|(-\d+))=(-?\d+)', equation):
            constant = next(v for v in linear.groups()[1:4] if v is not None)
            result = (Fraction(linear[5]) - int(constant)) / int(linear[1])
        elif quotient := re.fullmatch(r'\\dfrac\{x\}\{(\d+)\}=(.+)', equation):
            rhs = scalar(quotient[2])
            if rhs and not rhs[1]:
                result = int(quotient[1]) * rhs[0]
        if result is not None:
            return [i for i, v in enumerate(options) if v == (result, False)]
    return None

SITE = Path(__file__).resolve().parents[2]
src = (SITE / 'data/questions.js').read_text(encoding='utf-8-sig')
assert src.startswith('window.AM_QUESTION_BANK'), src[:40]
data = json.loads(src[src.index('{'):src.rindex('}') + 1])
qs = data['questions']
print('total:', data['totalCount'], len(qs))
assert data['totalCount'] == len(qs)

topics_src = (SITE / 'js/core/topics.js').read_text(encoding='utf-8')
topic_ids = set(re.findall(r'\["([6-9]-C\d+-B\d+)"', topics_src))
print('topics in topics.js:', len(topic_ids))

ids = set()
errs = collections.Counter()
math_checked = 0
for q in qs:
    if q['id'] in ids:
        errs['dup id: ' + q['id']] += 1
    ids.add(q['id'])
    if q['topicId'] not in topic_ids:
        errs['unknown topic ' + q['topicId']] += 1
    if q['type'] == 'mcq':
        if sum(1 for o in q['options'] if o['isCorrect']) != 1:
            errs['mcq bad correct'] += 1
        if not all(o['content'].strip() for o in q['options']):
            errs['mcq empty option'] += 1
        if len({o['content'].strip() for o in q['options']}) != len(q['options']):
            errs['mcq duplicate option: ' + q['id']] += 1
        scalars = [scalar(o['content']) for o in q['options']]
        numeric = [value for value in scalars if value is not None]
        if len(set(numeric)) != len(numeric):
            errs['mcq equivalent numeric options: ' + q['id']] += 1
        expected = mathematical_choices(q, scalars)
        if expected is not None:
            math_checked += 1
            keyed = [i for i, o in enumerate(q['options']) if o['isCorrect']]
            if keyed != expected:
                errs['math key differs: ' + q['id']] += 1
    elif q['type'] == 'tf':
        if not (2 <= len(q['statements']) <= 5):
            errs['tf count'] += 1
    elif q['type'] == 'shortans':
        if not q.get('correctAnswer'):
            errs['shortans empty'] += 1
    else:
        errs['odd type ' + q['type']] += 1
    if not q['prompt'].strip():
        errs['empty prompt'] += 1
    for field in [q['prompt'], q.get('solution') or '']:
        if '\\begin{itemchoice}' in field or '\\itemch' in field:
            errs['leftover itemchoice'] += 1
        if 'tikzpicture' in field:
            errs['leftover tikz'] += 1
    if any("('raw'," in o['content'] for o in q.get('options', [])):
        errs['placeholder option: ' + q['id']] += 1
print('errors:', dict(errs) or 'NONE')
print('independently calculated answers:', math_checked)

# odd $ count check (unbalanced math) per question
unb = 0
for q in qs:
    blob = q['prompt'] + (q.get('solution') or '')
    for o in q.get('options', []):
        blob += o['content']
    for s in q.get('statements', []):
        blob += s['content']
    # count unescaped $
    n = len(re.findall(r'(?<!\\)\$', blob.replace('\\\\', '')))
    if n % 2 == 1:
        unb += 1
print('questions with odd $ count:', unb)

# per-type counts
print(collections.Counter(q['type'] for q in qs))
print(collections.Counter(q['level'] for q in qs))
print(collections.Counter(q['source'] for q in qs if '::x-' in q['id']))
if errs or unb:
    raise SystemExit(1)
