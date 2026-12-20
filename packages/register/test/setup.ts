// Tell React these tests drive it with act(), so it doesn't warn that the environment isn't set up.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
