export type SupportedLanguage = 'cpp' | 'python' | 'javascript';

export interface LanguageStrategy {
  readonly name: SupportedLanguage;
  readonly image: string;
  readonly sourceFileName: string;
  /** Shell command to compile (undefined for interpreted languages) */
  getCompileCommand(): string | undefined;
  /** Shell command to execute against a single input file */
  getRunCommand(inputFile: string): string;
}

export class CppStrategy implements LanguageStrategy {
  readonly name = 'cpp';
  readonly image = 'judge-cpp';
  readonly sourceFileName = 'main.cpp';

  getCompileCommand(): string {
    // -O2 for standard CP optimization; output binary to /tmp/main (writable tmpfs)
    return 'g++ -O2 -std=c++20 /sandbox/main.cpp -o /tmp/main';
  }

  getRunCommand(inputFile: string): string {
    return `/tmp/main < /sandbox/${inputFile}`;
  }
}

export class PythonStrategy implements LanguageStrategy {
  readonly name = 'python';
  readonly image = 'judge-python';
  readonly sourceFileName = 'main.py';

  getCompileCommand(): undefined {
    return undefined;
  }

  getRunCommand(inputFile: string): string {
    return `python3 -I /sandbox/main.py < /sandbox/${inputFile}`;
  }
}

export class JsStrategy implements LanguageStrategy {
  readonly name = 'javascript';
  readonly image = 'judge-js';
  readonly sourceFileName = 'main.js';

  getCompileCommand(): undefined {
    return undefined;
  }

  getRunCommand(inputFile: string): string {
    return `node --max-old-space-size=192 /sandbox/main.js < /sandbox/${inputFile}`;
  }
}

export class LanguageFactory {
  private static readonly strategies: Record<SupportedLanguage, LanguageStrategy> = {
    cpp: new CppStrategy(),
    python: new PythonStrategy(),
    javascript: new JsStrategy(),
  };

  static getStrategy(lang: SupportedLanguage): LanguageStrategy {
    const strategy = this.strategies[lang];
    if (!strategy) throw new Error(`Unsupported language: ${lang}`);
    return strategy;
  }
}