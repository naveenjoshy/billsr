import './Loader.css'

function CoinSide({ side }) {
  return (
    <div className={`app-loader-side app-loader-${side}`}>
      <svg width="100%" height="100%" viewBox="0 0 100 100">
        <circle cx="50" cy="50" r="50" fill="#F7931A" />
        <text x="50" y="50" fill="white" fontSize="62" fontWeight="700" textAnchor="middle" dominantBaseline="central">₹</text>
      </svg>
    </div>
  )
}

export function Loader() {
  return (
    <div className="app-loader" role="status">
      <div className="app-loader-coin" aria-hidden="true">
        <CoinSide side="heads" />
        <CoinSide side="tails" />
      </div>
      <span>Loading....</span>
    </div>
  )
}
